"""FR-043 / AL-315, AL-316, AL-318: normalized citations table, persistence, formatting, and RLS."""
import uuid

import pytest
from sqlalchemy import func, select
from sqlalchemy.exc import DBAPIError

from backend.app.db.rls import configure_rls_context
from backend.app.models.conversation import Citation
from backend.app.models.document import Document
from backend.app.schemas.chat import ChatAnswer, ChatSource, ClaimCheck
from backend.app.services import conversation_store
from backend.tests.conftest import TestingSessionLocal


def _source(
    marker: int,
    document_id: str | None = None,
    document_name: str = "Handbook.pdf",
    page: int | None = 3,
    section: str | None = "Leave",
) -> ChatSource:
    return ChatSource(
        marker=marker,
        document_id=document_id or str(uuid.uuid4()),
        document_name=document_name,
        page=page,
        section=section,
        source_type="text",
        text="Full-time staff receive 22 days of paid leave.",
        score=0.9,
        highlight="Full-time staff receive 22 days of paid leave.",
    )


# ---------------------------------------------------------------- unit tests (AL-316 / AL-318)


def test_format_citation_label_handles_full_and_missing_metadata():
    assert conversation_store.format_citation_label(_source(1, page=3, section="Leave")) == (
        "[Handbook.pdf, p. 3, §Leave]"
    )
    assert conversation_store.format_citation_label(_source(1, page=None, section="Leave")) == (
        "[Handbook.pdf, §Leave]"
    )
    assert conversation_store.format_citation_label(_source(1, page=7, section=None)) == (
        "[Handbook.pdf, p. 7]"
    )
    assert conversation_store.format_citation_label(_source(1, page=None, section=None)) == (
        "[Handbook.pdf]"
    )


def test_build_citation_rows_maps_multiple_markers_and_skips_duplicates_or_bad_ids():
    doc1, doc2 = uuid.uuid4(), uuid.uuid4()
    msg_id, user_id = uuid.uuid4(), uuid.uuid4()
    answer = ChatAnswer(
        conversation_id=uuid.uuid4(),
        message_id=msg_id,
        answer="Leave is 22 days [1] and notice is 2 weeks [2].",
        sources=[
            _source(1, str(doc1), "Handbook.pdf", page=3, section="Leave"),
            _source(1, str(doc1), "Handbook.pdf", page=3, section="Leave"),  # duplicate marker
            _source(2, str(doc2), "Policy.pdf", page=None, section=None),
            _source(3, "not-a-uuid", "Bad.pdf", page=1, section="X"),
        ],
        claims=[
            ClaimCheck(
                text="Leave is 22 days",
                markers=[1],
                supported=True,
                score=0.92,
                chunk_id=f"{doc1}:0",
            ),
            ClaimCheck(
                text="Notice is 2 weeks",
                markers=[2],
                supported=True,
                score=0.88,
                chunk_id=f"{doc2}:4",
            ),
        ],
    )

    rows = conversation_store.build_citation_rows(msg_id, user_id, answer)
    assert len(rows) == 2
    assert [(r.marker, r.document_id, r.chunk_id, r.page, r.section) for r in rows] == [
        (1, doc1, f"{doc1}:0", 3, "Leave"),
        (2, doc2, f"{doc2}:4", None, None),
    ]


# ---------------------------------------------------------------- DB + RLS tests (AL-315 / AL-316 / AL-318)


async def _seed_doc(session, user_id: uuid.UUID, filename: str = "handbook.pdf") -> Document:
    doc = Document(
        id=uuid.uuid4(),
        user_id=user_id,
        filename=filename,
        file_path=f"/tmp/{uuid.uuid4()}.pdf",
        mime_type="application/pdf",
        file_size=128,
        file_hash=uuid.uuid4().hex * 2,
        status="indexed",
        visibility="private",
    )
    session.add(doc)
    await session.flush()
    return doc


@pytest.mark.asyncio
async def test_save_turn_persists_normalized_citations_and_cascades_on_document_delete(test_user):
    async with TestingSessionLocal() as session:
        await configure_rls_context(session, test_user.id, "user")
        doc1 = await _seed_doc(session, test_user.id, "handbook.pdf")
        doc2 = await _seed_doc(session, test_user.id, "policy.pdf")
        await session.commit()

    conv_id, msg_id = uuid.uuid4(), uuid.uuid4()
    answer = ChatAnswer(
        conversation_id=conv_id,
        message_id=msg_id,
        answer="Leave is 22 days [1] and remote work is allowed [2].",
        sources=[
            _source(1, str(doc1.id), "handbook.pdf", page=4, section="PTO"),
            _source(2, str(doc2.id), "policy.pdf", page=None, section=None),
        ],
        claims=[
            ClaimCheck(text="Leave is 22 days", markers=[1], supported=True, score=0.95, chunk_id=f"{doc1.id}:2"),
            ClaimCheck(text="Remote work is allowed", markers=[2], supported=True, score=0.9, chunk_id=f"{doc2.id}:0"),
        ],
    )

    async with TestingSessionLocal() as session:
        await conversation_store.save_turn(
            session,
            user_id=test_user.id,
            question="What are the leave and remote policies?",
            answer=answer,
            create_if_missing=True,
        )

    # Both normalized Citation rows exist under the owner's RLS context
    async with TestingSessionLocal() as session:
        await configure_rls_context(session, test_user.id, "user")
        stored = (
            await session.execute(
                select(Citation).where(Citation.message_id == msg_id).order_by(Citation.marker.asc())
            )
        ).scalars().all()
        assert len(stored) == 2
        assert stored[0].marker == 1 and stored[0].document_id == doc1.id
        assert stored[0].chunk_id == f"{doc1.id}:2" and stored[0].page == 4 and stored[0].section == "PTO"
        assert stored[1].marker == 2 and stored[1].document_id == doc2.id
        assert stored[1].page is None and stored[1].section is None

        # Deleting doc1 cascades and removes only doc1's citation row
        loaded_doc1 = await session.get(Document, doc1.id)
        await session.delete(loaded_doc1)
        await session.commit()

        remaining = (
            await session.execute(select(Citation).where(Citation.message_id == msg_id))
        ).scalars().all()
        assert [c.document_id for c in remaining] == [doc2.id]

    # Deleting the conversation cascades and removes remaining citation rows
    async with TestingSessionLocal() as session:
        await conversation_store.delete_conversation(session, test_user.id, conv_id)
        await configure_rls_context(session, test_user.id, "user")
        count = (
            await session.execute(select(func.count()).select_from(Citation).where(Citation.message_id == msg_id))
        ).scalar_one()
        assert count == 0


@pytest.mark.asyncio
@pytest.mark.isolation
async def test_citations_table_rls_blocks_cross_user_read_and_insert(test_user, test_user_2):
    async with TestingSessionLocal() as session:
        await configure_rls_context(session, test_user.id, "user")
        doc = await _seed_doc(session, test_user.id, "secret.pdf")
        await session.commit()

    conv_id, msg_id = uuid.uuid4(), uuid.uuid4()
    answer = ChatAnswer(
        conversation_id=conv_id,
        message_id=msg_id,
        answer="Secret fact [1].",
        sources=[_source(1, str(doc.id), "secret.pdf", page=1, section="Confidential")],
    )
    async with TestingSessionLocal() as session:
        await conversation_store.save_turn(
            session,
            user_id=test_user.id,
            question="What is the secret?",
            answer=answer,
            create_if_missing=True,
        )

    # User B sees 0 of User A's citations and cannot insert a citation onto User A's message
    async with TestingSessionLocal() as other:
        await configure_rls_context(other, test_user_2.id, "user")
        visible = (await other.execute(select(Citation).where(Citation.message_id == msg_id))).scalars().all()
        assert visible == []

        for owner in (test_user.id, test_user_2.id):
            with pytest.raises(DBAPIError):
                async with other.begin_nested():
                    other.add(
                        Citation(
                            message_id=msg_id,
                            user_id=owner,
                            marker=2,
                            document_id=doc.id,
                            chunk_id="forged:0",
                        )
                    )
                    await other.flush()
        await other.rollback()

    # Unauthenticated connection sees 0 citations
    async with TestingSessionLocal() as anonymous:
        assert (await anonymous.execute(select(func.count()).select_from(Citation))).scalar_one() == 0
