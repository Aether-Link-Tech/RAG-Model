
import uuid

import pytest

from backend.app.core.config import settings
from backend.app.services import conversation_context

from datetime import datetime, timedelta, timezone

from backend.app.models.conversation import Conversation, Message

def make_turn(number: int) -> conversation_context.ConversationTurn:
    return conversation_context.ConversationTurn(
        question=f"Question {number}",
        answer=f"Answer {number}",
    )




async def _return_turns(turns):
    return turns


@pytest.mark.asyncio
async def test_select_history_prioritizes_recent_and_relevant_older_turns(
    monkeypatch,
):
    turns = [make_turn(i) for i in range(25)]
    turns[3] = conversation_context.ConversationTurn(
        "MATCH_OLD topic question",
        "Important older answer",
    )

    monkeypatch.setattr(
        conversation_context,
        "_load_turns",
        lambda *args: _return_turns(turns),
    )
    monkeypatch.setattr(settings, "CONVERSATION_RECENT_TURNS", 2)
    monkeypatch.setattr(settings, "CONVERSATION_MAX_RELEVANT_TURNS", 1)
    monkeypatch.setattr(settings, "CONVERSATION_MAX_CONTEXT_TOKENS", 1500)

    async def fake_embed_texts(texts):
        return [
            [1.0, 0.0] if text == "current topic" or "MATCH_OLD" in text
            else [0.0, 1.0]
            for text in texts
        ]

    monkeypatch.setattr(conversation_context, "embed_texts", fake_embed_texts)

    history = await conversation_context.select_history(
        None, uuid.uuid4(), uuid.uuid4(), "current topic"
    )

    contents = [message["content"] for message in history]

    assert any("MATCH_OLD" in content for content in contents)
    assert any("Question 23" in content for content in contents)
    assert any("Question 24" in content for content in contents)
    assert len(history) == 6


@pytest.mark.asyncio
async def test_irrelevant_older_turns_are_dropped(monkeypatch):
    turns = [make_turn(i) for i in range(10)]

    monkeypatch.setattr(
        conversation_context,
        "_load_turns",
        lambda *args: _return_turns(turns),
    )
    monkeypatch.setattr(settings, "CONVERSATION_RECENT_TURNS", 2)
    monkeypatch.setattr(settings, "CONVERSATION_MAX_RELEVANT_TURNS", 5)

    async def fake_embed_texts(texts):
        return [
            [1.0, 0.0] if text == "current topic" else [0.0, 1.0]
            for text in texts
        ]

    monkeypatch.setattr(conversation_context, "embed_texts", fake_embed_texts)

    history = await conversation_context.select_history(
        None, uuid.uuid4(), uuid.uuid4(), "current topic"
    )

    contents = " ".join(message["content"] for message in history)

    assert "Question 8" in contents
    assert "Question 9" in contents
    assert "Question 0" not in contents
    assert len(history) == 4


@pytest.mark.asyncio
async def test_history_respects_token_budget_and_keeps_complete_pairs(monkeypatch):
    turns = [
        conversation_context.ConversationTurn(
            f"Question {i} with several words",
            f"Answer {i} with several words",
        )
        for i in range(10)
    ]

    monkeypatch.setattr(
        conversation_context,
        "_load_turns",
        lambda *args: _return_turns(turns),
    )
    monkeypatch.setattr(settings, "CONVERSATION_RECENT_TURNS", 10)
    monkeypatch.setattr(settings, "CONVERSATION_MAX_CONTEXT_TOKENS", 50)

    history = await conversation_context.select_history(
        None, uuid.uuid4(), uuid.uuid4(), "current topic", semantic=False
    )

    estimated_tokens = sum(
        conversation_context.count_tokens(message["content"])
        + conversation_context.MESSAGE_OVERHEAD
        for message in history
    )

    assert estimated_tokens <= 50
    assert len(history) % 2 == 0

    for index in range(0, len(history), 2):
        assert history[index]["role"] == "user"
        assert history[index + 1]["role"] == "assistant"


@pytest.mark.asyncio
async def test_insufficient_budget_drops_entire_turn(monkeypatch):
    turns = [make_turn(1)]

    monkeypatch.setattr(
        conversation_context,
        "_load_turns",
        lambda *args: _return_turns(turns),
    )
    monkeypatch.setattr(settings, "CONVERSATION_RECENT_TURNS", 1)
    monkeypatch.setattr(settings, "CONVERSATION_MAX_CONTEXT_TOKENS", 7)

    history = await conversation_context.select_history(
        None, uuid.uuid4(), uuid.uuid4(), "current topic", semantic=False
    )

    assert history == []

@pytest.mark.asyncio
async def test_unexpected_embedding_error_falls_back_to_recent_turns(monkeypatch):
    turns = [make_turn(i) for i in range(8)]

    monkeypatch.setattr(
        conversation_context,
        "_load_turns",
        lambda *args: _return_turns(turns),
    )
    monkeypatch.setattr(settings, "CONVERSATION_RECENT_TURNS", 2)
    monkeypatch.setattr(settings, "CONVERSATION_MAX_RELEVANT_TURNS", 5)

    async def failing_embed(texts):
        raise RuntimeError("Unexpected embedding service failure")

    monkeypatch.setattr(conversation_context, "embed_texts", failing_embed)

    history = await conversation_context.select_history(
        None, uuid.uuid4(), uuid.uuid4(), "current topic"
    )

    contents = " ".join(message["content"] for message in history)

    assert "Question 6" in contents
    assert "Question 7" in contents
    assert "Question 0" not in contents
    assert len(history) == 4


@pytest.mark.asyncio
async def test_missing_conversation_returns_empty_history(monkeypatch):
    async def should_not_load(*args):
        pytest.fail("History should not be loaded without a conversation ID")

    monkeypatch.setattr(conversation_context, "_load_turns", should_not_load)

    history = await conversation_context.select_history(
        None, uuid.uuid4(), None, "current topic"
    )

    assert history == []


@pytest.mark.asyncio
async def test_load_turns_returns_latest_complete_owner_scoped_pairs(
    db_session, test_user, monkeypatch
):
    monkeypatch.setattr(settings, "CONVERSATION_MAX_HISTORY_TURNS", 2)

    conversation = Conversation(
        user_id=test_user.id,
        title="Context history test",
    )
    db_session.add(conversation)
    await db_session.flush()

    base_time = datetime.now(timezone.utc)
    messages = []

    for number in range(1, 4):
        timestamp = base_time + timedelta(seconds=number * 2)

        messages.extend([
            Message(
                conversation_id=conversation.id,
                user_id=test_user.id,
                role="user",
                content=f"Question {number}",
                created_at=timestamp,
            ),
            Message(
                conversation_id=conversation.id,
                user_id=test_user.id,
                role="assistant",
                content=f"Answer {number}",
                created_at=timestamp + timedelta(seconds=1),
            ),
        ])

    db_session.add_all(messages)
    await db_session.commit()

    turns = await conversation_context._load_turns(
        db_session,
        test_user.id,
        conversation.id,
    )

    assert turns == [
        conversation_context.ConversationTurn("Question 2", "Answer 2"),
        conversation_context.ConversationTurn("Question 3", "Answer 3"),
    ]

    # Explicit user scoping must prevent another user ID from loading these turns.
    other_user_turns = await conversation_context._load_turns(
        db_session,
        uuid.uuid4(),
        conversation.id,
    )

    assert other_user_turns == []


@pytest.mark.asyncio
async def test_history_answers_lose_their_old_citation_markers(db_session, test_user):
    """#95 review: [n] in an earlier answer points at that turn's passages, not today's."""
    conversation = Conversation(user_id=test_user.id, title="Markers test")
    db_session.add(conversation)
    await db_session.flush()
    now = datetime.now(timezone.utc)
    db_session.add_all([
        Message(conversation_id=conversation.id, user_id=test_user.id, role="user",
                content="When is the audit?", created_at=now),
        Message(conversation_id=conversation.id, user_id=test_user.id, role="assistant",
                content="The audit is on 30 June [1] and lasts two days [2, 3].",
                created_at=now + timedelta(seconds=1)),
    ])
    await db_session.commit()

    turns = await conversation_context._load_turns(db_session, test_user.id, conversation.id)

    assert turns == [
        conversation_context.ConversationTurn("When is the audit?", "The audit is on 30 June and lasts two days."),
    ]
