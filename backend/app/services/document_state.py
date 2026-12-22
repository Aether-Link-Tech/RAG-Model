"""Checks that a document being indexed still exists (AL-422).

A user can delete a document while the worker is still processing it. Long steps (OCR,
preview, embedding) call `ensure_document_exists` first, so the job stops instead of
spending minutes of CPU on a document that is gone.
"""
from __future__ import annotations

import uuid

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.models.document import Document


class DocumentDeletedError(RuntimeError):
    """The document was deleted while it was being indexed; stop without writing anything."""


async def ensure_document_exists(db: AsyncSession, document_id: uuid.UUID) -> None:
    # No autoflush: flushing pending child rows (images, chunks) would lock the document row
    # and make a concurrent delete wait for this job.
    with db.no_autoflush:
        result = await db.execute(select(Document.id).where(Document.id == document_id))
    if result.scalar_one_or_none() is None:
        raise DocumentDeletedError(f"Document {document_id} was deleted during indexing")
