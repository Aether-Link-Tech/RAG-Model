"""Metadata filters for retrieval (FR-025 / AL-227).

Filters are resolved in PostgreSQL to the set of document ids the caller may already
read *and* that match. Search is then restricted to that set on top of the existing
owner/visibility rules, so a filter can only narrow results, never widen access
(AL-228). Every returned chunk still passes authorize_retrieved_chunks (AL-128).
"""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from typing import Optional

from sqlalchemy import func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from backend.app.models.collection import Collection
from backend.app.models.document import Document
from backend.app.schemas.retrieval import RetrievalFilters


class CollectionNotFoundError(LookupError):
    """The collection does not exist or belongs to someone else (reported alike)."""


def _start_of_day(value) -> datetime:
    return datetime(value.year, value.month, value.day, tzinfo=timezone.utc)


async def resolve_document_ids(
    db: AsyncSession,
    user_id: uuid.UUID,
    filters: Optional[RetrievalFilters],
) -> Optional[frozenset[str]]:
    """Ids of readable documents matching every filter; None when no filter applies."""
    if filters is None or filters.is_empty():
        return None

    conditions = [
        Document.status == "indexed",
        or_(Document.user_id == user_id, Document.visibility == "public"),
    ]
    if filters.collection_id is not None:
        owned = await db.execute(
            select(Collection.id).where(
                Collection.id == filters.collection_id, Collection.user_id == user_id
            )
        )
        if owned.scalar_one_or_none() is None:
            raise CollectionNotFoundError("Collection not found")
        conditions.append(Document.collection_id == filters.collection_id)
    if filters.document_ids is not None:
        conditions.append(Document.id.in_(filters.document_ids))
    if filters.uploaded_from is not None:
        conditions.append(Document.created_at >= _start_of_day(filters.uploaded_from))
    if filters.uploaded_to is not None:  # inclusive: up to the end of that day (UTC)
        conditions.append(Document.created_at < _start_of_day(filters.uploaded_to) + timedelta(days=1))
    if filters.file_types is not None:
        conditions.append(
            or_(*(func.lower(Document.filename).like(f"%.{kind}") for kind in filters.file_types))
        )

    result = await db.execute(select(Document.id).where(*conditions))
    return frozenset(str(document_id) for document_id in result.scalars())
