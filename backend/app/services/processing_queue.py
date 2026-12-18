"""Per-user processing queue and time limits (FR-087 / AL-358).

* At most MAX_PROCESSING_PER_USER of a user's documents are 'processing' at once. A worker
  claims a slot under the user's processing lock before it starts; without a free slot the
  document stays 'queued' and its job tries again a little later.
* A document may process for a time that grows with its size: PROCESSING_TIME_LIMIT_BASE_SECONDS
  plus PROCESSING_TIME_LIMIT_PER_100MB_SECONDS per 100 MB, at most
  PROCESSING_TIME_LIMIT_MAX_SECONDS. Past it, processing is stopped and the document is marked
  failed, so its owner can retry it.
* A document still 'processing' after its deadline (for example, the worker was killed) is
  stuck. It is marked failed when its owner's documents are read or a slot is claimed.
"""
from __future__ import annotations

import logging
import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.core.config import settings
from backend.app.db.locks import lock_user_processing
from backend.app.models.document import Document

logger = logging.getLogger(__name__)

# How long a stopped job may take to save its result before its document counts as stuck.
DEADLINE_GRACE_SECONDS = 120


def processing_time_limit(file_size: int) -> int:
    """Seconds a document of `file_size` bytes may process: base + per 100 MB, capped."""
    for_size = settings.PROCESSING_TIME_LIMIT_PER_100MB_SECONDS * max(0, file_size) // (100 * 1024 * 1024)
    return min(
        settings.PROCESSING_TIME_LIMIT_MAX_SECONDS,
        settings.PROCESSING_TIME_LIMIT_BASE_SECONDS + for_size,
    )


def time_limit_message(file_size: int) -> str:
    minutes = max(1, round(processing_time_limit(file_size) / 60))
    return f"Processing did not finish within the {minutes}-minute limit for this file. You can retry."


def start_processing(document: Document, status: str = "processing") -> int:
    """Give `document` `status` and a fresh deadline; returns its time limit in seconds.

    `status` is 'processing', or 'scanning' for a staged upload that still needs its malware
    scan (FR-091); both hold a processing slot.

    Every path that starts processing calls this, so a deadline left from an earlier run can
    never make a running document look stuck. The caller commits.
    """
    limit = processing_time_limit(document.file_size)
    document.status = status
    document.error_message = None
    document.processing_deadline = datetime.now(timezone.utc) + timedelta(
        seconds=limit + DEADLINE_GRACE_SECONDS
    )
    return limit


# AL-373: a document being malware-scanned holds a processing slot just like one being indexed.
ACTIVE_STATUSES = ("scanning", "processing")


async def fail_stuck_documents(db: AsyncSession, user_id: uuid.UUID) -> int:
    """Mark the user's documents still scanning or processing after their deadline as failed.

    Returns how many were marked. The change is flushed, so later queries in the same
    transaction see it; the caller commits.
    """
    if not isinstance(db, AsyncSession):
        return 0
    stuck = (
        await db.execute(
            select(Document).where(
                Document.user_id == user_id,
                Document.status.in_(ACTIVE_STATUSES),
                Document.processing_deadline < func.now(),
            )
        )
    ).scalars().all()
    for document in stuck:
        document.status = "failed"
        document.error_message = time_limit_message(document.file_size)
        logger.warning("Document %s was stuck in processing and is marked failed", document.id)
    if stuck:
        await db.flush()  # sessions without autoflush would still count them as processing
    return len(stuck)


async def claim_processing_slot(
    db: AsyncSession, document: Document, status: str = "processing"
) -> int | None:
    """Start processing `document` if its owner has a free slot.

    Returns the document's time limit in seconds, or None when no slot is free (the document
    stays queued). Counting and claiming happen under the owner's processing lock, which the
    commit releases, so two workers can never take the same last slot. Stuck documents are
    failed first, so they free their slots.
    """
    if not isinstance(db, AsyncSession):
        # Unit tests with an in-memory session: there is nothing to count.
        return settings.PROCESSING_TIME_LIMIT_MAX_SECONDS
    owner_id = document.user_id
    await lock_user_processing(db, owner_id)
    await fail_stuck_documents(db, owner_id)
    busy = await db.scalar(
        select(func.count(Document.id)).where(
            Document.user_id == owner_id,
            Document.status.in_(ACTIVE_STATUSES),
            Document.id != document.id,
        )
    )
    if settings.MAX_PROCESSING_PER_USER > 0 and busy >= settings.MAX_PROCESSING_PER_USER:
        await db.commit()  # keeps any stuck documents marked failed and releases the lock
        return None

    limit = start_processing(document, status)
    await db.commit()
    return limit
