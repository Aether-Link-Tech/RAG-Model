"""FR-006 conversation memory isolation (AL-133, AL-183: TC-ISO-03 / TC-ISO-04).

TC-ISO-03: conversation history only loads the caller's conversations and messages.
TC-ISO-04: citations stored on messages never leak to another user.
"""
import uuid

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError

from backend.app.db.rls import configure_rls_context
from backend.app.models.conversation import Conversation, Message
from backend.app.models.document import Document
from backend.app.schemas.chat import ChatAnswer, ChatSource, ClaimCheck
from backend.app.services import conversation_store
from backend.tests.conftest import TestingSessionLocal


async def _seed(owner_id) -> tuple[uuid.UUID, uuid.UUID]:
    async with TestingSessionLocal() as session:
        await configure_rls_context(session, owner_id, "user")
        conversation = Conversation(user_id=owner_id, title="Quarterly plan")
        session.add(conversation)
        await session.flush()
        message = Message(
            conversation_id=conversation.id,
            user_id=owner_id,
            role="assistant",
            content="Revenue grew 12% according to the board deck.",
            citations=[{"document_id": str(uuid.uuid4()), "chunk_id": "c-1", "filename": "board.pdf"}],
        )
        session.add(message)
        await session.commit()
        return conversation.id, message.id


@pytest.mark.asyncio
async def test_tc_iso_03_conversation_history_is_owner_only(test_user, test_user_2):
    conversation_id, message_id = await _seed(test_user.id)

    async with TestingSessionLocal() as owner:
        await configure_rls_context(owner, test_user.id, "user")
        assert (await owner.execute(select(func.count()).select_from(Message))).scalar_one() >= 1
        await owner.rollback()

    async with TestingSessionLocal() as other:
        await configure_rls_context(other, test_user_2.id, "user")
        assert (await other.get(Conversation, conversation_id)) is None
        assert (await other.get(Message, message_id)) is None
        leaked = await other.execute(select(Message).where(Message.user_id == test_user.id))
        assert leaked.scalars().all() == []
        # Updates and deletes on someone else's rows affect nothing
        result = await other.execute(
            text("UPDATE conversations SET title = 'pwned' WHERE id = :id"), {"id": conversation_id}
        )
        assert result.rowcount == 0
        result = await other.execute(text("DELETE FROM messages WHERE id = :id"), {"id": message_id})
        assert result.rowcount == 0
        await other.rollback()

    # Admins get no special access to other users' conversations
    async with TestingSessionLocal() as admin:
        await configure_rls_context(admin, test_user_2.id, "admin")
        assert (await admin.get(Conversation, conversation_id)) is None
        await admin.rollback()


@pytest.mark.asyncio
async def test_tc_iso_04_messages_and_citations_cannot_cross_users(test_user, test_user_2):
    conversation_id, _ = await _seed(test_user.id)

    async with TestingSessionLocal() as other:
        await configure_rls_context(other, test_user_2.id, "user")
        # Citations are only reachable through messages, which RLS hides
        citations = await other.execute(text("SELECT citations FROM messages WHERE citations IS NOT NULL"))
        assert all("board.pdf" not in str(row[0]) for row in citations)

        # Cannot inject a message into another user's conversation, under either owner id
        for owner in (test_user.id, test_user_2.id):
            with pytest.raises(DBAPIError):
                async with other.begin_nested():
                    other.add(Message(conversation_id=conversation_id, user_id=owner, role="user", content="hi"))
                    await other.flush()
        await other.rollback()


async def _seed_document(owner_id, *, filename: str = "doc.pdf", visibility: str = "private") -> uuid.UUID:
    doc_id = uuid.uuid4()
    async with TestingSessionLocal() as session:
        await configure_rls_context(session, owner_id, "user")
        session.add(
            Document(
                id=doc_id,
                user_id=owner_id,
                filename=filename,
                file_path=f"/tmp/{doc_id}.pdf",
                mime_type="application/pdf",
                file_size=128,
                file_hash=uuid.uuid4().hex + uuid.uuid4().hex,
                status="indexed",
                visibility=visibility,
            )
        )
        await session.commit()
    return doc_id


async def _seed_conversation_with_sources(
    owner_id,
    *,
    sources: list[dict],
    claims: list[dict] | None = None,
    content: str = "Answer citing [1].",
) -> uuid.UUID:
    async with TestingSessionLocal() as session:
        await configure_rls_context(session, owner_id, "user")
        conv = Conversation(user_id=owner_id, title="Citation privacy test")
        session.add(conv)
        await session.flush()
        session.add(
            Message(
                conversation_id=conv.id,
                user_id=owner_id,
                role="assistant",
                content=content,
                citations={"sources": sources, "claims": claims or []},
            )
        )
        await session.commit()
        return conv.id


@pytest.mark.asyncio
async def test_tc_iso_04_stored_citation_dropped_when_document_deleted(test_user):
    doc_id = await _seed_document(test_user.id, filename="deleted.pdf", visibility="private")
    conv_id = await _seed_conversation_with_sources(
        test_user.id,
        sources=[
            {
                "marker": 1,
                "document_id": str(doc_id),
                "document_name": "deleted.pdf",
                "text": "Sensitive excerpt",
                "score": 0.91,
            }
        ],
        claims=[{"text": "Claim from deleted doc [1].", "markers": [1], "supported": True, "score": 0.9}],
    )

    async with TestingSessionLocal() as session:
        await configure_rls_context(session, test_user.id, "user")
        doc = await session.get(Document, doc_id)
        await session.delete(doc)
        await session.commit()

    async with TestingSessionLocal() as session:
        detail = await conversation_store.get_conversation_detail(session, test_user.id, conv_id)
        assert len(detail.messages) == 1
        assert detail.messages[0].content == "Answer citing [1]."
        assert detail.messages[0].sources == []
        assert detail.messages[0].claims == []


@pytest.mark.asyncio
async def test_tc_iso_04_stored_citation_dropped_when_other_user_unpublishes_document(test_user, test_user_2):
    pub_doc_id = await _seed_document(test_user_2.id, filename="shared.pdf", visibility="public")
    conv_id = await _seed_conversation_with_sources(
        test_user.id,
        sources=[
            {
                "marker": 1,
                "document_id": str(pub_doc_id),
                "document_name": "shared.pdf",
                "text": "Previously public excerpt",
                "score": 0.88,
            }
        ],
        claims=[{"text": "Supported while public [1].", "markers": [1], "supported": True, "score": 0.88}],
    )

    # User A can see the citation while User B's document is public
    async with TestingSessionLocal() as session:
        detail = await conversation_store.get_conversation_detail(session, test_user.id, conv_id)
        assert [s.document_id for s in detail.messages[0].sources] == [str(pub_doc_id)]

    # Replace the public doc with a private doc under the same ID owned by test_user_2
    # (visibility is immutable in-place via DB trigger, so delete + re-insert simulates unpublishing).
    async with TestingSessionLocal() as session:
        await configure_rls_context(session, test_user_2.id, "user")
        doc = await session.get(Document, pub_doc_id)
        await session.delete(doc)
        await session.flush()
        session.add(
            Document(
                id=pub_doc_id,
                user_id=test_user_2.id,
                filename="shared.pdf",
                file_path=f"/tmp/{pub_doc_id}.pdf",
                mime_type="application/pdf",
                file_size=128,
                file_hash=uuid.uuid4().hex + uuid.uuid4().hex,
                status="indexed",
                visibility="private",
            )
        )
        await session.commit()

    # User A's conversation detail now drops the unpublished citation and its claim
    async with TestingSessionLocal() as session:
        detail = await conversation_store.get_conversation_detail(session, test_user.id, conv_id)
        assert detail.messages[0].sources == []
        assert detail.messages[0].claims == []


@pytest.mark.asyncio
async def test_tc_iso_04_live_answer_drops_foreign_private_citation(test_user, test_user_2):
    own_doc_id = await _seed_document(test_user.id, filename="mine.pdf", visibility="private")
    foreign_doc_id = await _seed_document(test_user_2.id, filename="theirs.pdf", visibility="private")

    answer = ChatAnswer(
        conversation_id=uuid.uuid4(),
        message_id=uuid.uuid4(),
        answer="Combined [1] and [2].",
        sources=[
            ChatSource(marker=1, document_id=str(own_doc_id), document_name="mine.pdf", text="Mine", score=0.9),
            ChatSource(marker=2, document_id=str(foreign_doc_id), document_name="theirs.pdf", text="Theirs", score=0.9),
        ],
        claims=[
            ClaimCheck(text="Own claim [1].", markers=[1], supported=True, score=0.9),
            ClaimCheck(text="Foreign claim [2].", markers=[2], supported=True, score=0.9),
        ],
    )

    async with TestingSessionLocal() as session:
        filtered = await conversation_store.sanitize_answer_citations(session, test_user.id, answer)
        assert [s.document_id for s in filtered.sources] == [str(own_doc_id)]
        assert [c.text for c in filtered.claims] == ["Own claim [1]."]


@pytest.mark.asyncio
async def test_tc_iso_04_internal_fields_stripped_from_citations(test_user):
    doc_id = await _seed_document(test_user.id, filename="clean.pdf", visibility="private")
    conv_id = await _seed_conversation_with_sources(
        test_user.id,
        sources=[
            {
                "marker": 1,
                "document_id": str(doc_id),
                "document_name": "clean.pdf",
                "text": "Clean excerpt",
                "score": 0.95,
                "user_id": str(test_user.id),
                "owner_id": str(test_user.id),
                "storage_path": "/secret/path/clean.pdf",
                "collection_name": "private_user_x",
            }
        ],
        claims=[
            {
                "text": "Clean claim [1].",
                "markers": [1],
                "supported": True,
                "score": 0.95,
                "chunk_id": f"{doc_id}:0",
            }
        ],
    )

    async with TestingSessionLocal() as session:
        detail = await conversation_store.get_conversation_detail(session, test_user.id, conv_id)
        dumped = detail.messages[0].sources[0].model_dump(mode="json")
        for forbidden in ("user_id", "owner_id", "storage_path", "collection_name"):
            assert forbidden not in dumped
        dumped_claim = detail.messages[0].claims[0].model_dump(mode="json")
        assert "chunk_id" not in dumped_claim

        live_answer = ChatAnswer(
            conversation_id=conv_id,
            message_id=uuid.uuid4(),
            answer="Clean [1].",
            sources=[ChatSource(marker=1, document_id=str(doc_id), document_name="clean.pdf", text="Clean", score=0.95)],
            claims=[ClaimCheck(text="Clean claim [1].", markers=[1], supported=True, score=0.95, chunk_id=f"{doc_id}:0")],
        )
        filtered = await conversation_store.sanitize_answer_citations(session, test_user.id, live_answer)
        assert "chunk_id" not in filtered.model_dump(mode="json")["claims"][0]
        rows = conversation_store.build_citation_rows(live_answer.message_id, test_user.id, filtered)
        assert rows[0].chunk_id == f"{doc_id}:0"


@pytest.mark.asyncio
async def test_unauthenticated_connections_see_no_conversations(test_user):
    await _seed(test_user.id)
    async with TestingSessionLocal() as anonymous:
        assert (await anonymous.execute(select(func.count()).select_from(Conversation))).scalar_one() == 0
        assert (await anonymous.execute(select(func.count()).select_from(Message))).scalar_one() == 0
