"""FR-029 Query Interpretation and Rewriting.

Acceptance criteria:
1. "Tell me about it" is rewritten to a specific query using history.
2. "What about its price?" is resolved to the specific entity.
3. The rewrite adds less than 500 ms (hard time budget, REWRITE_TIMEOUT_MS).
4. The original query is used if the rewrite fails.

API tests need PostgreSQL. Chroma, embeddings and the LLM are faked; the real-model
latency check runs only with RUN_REWRITE_MODEL=1 (needs Ollama).
"""
from __future__ import annotations

import asyncio
import io
import os
import re
import time
import uuid

import pytest
import pytest_asyncio
from sqlalchemy import text

from backend.app.api.v1 import documents as documents_api
from backend.app.core.config import settings
from backend.app.models.user import User
from backend.app.services import llm, qa, query_rewriter, text_similarity
from backend.app.services.document_ingest import index_document
from backend.app.services.query_rewriter import Turn, build_messages, clean_rewrite, needs_rewrite
from backend.tests.conftest import bearer, fake_embed, test_engine

LAPTOP = b"The Aurora X200 laptop costs 1499 euros and weighs 1.2 kg. It has a 14 inch screen."
PRINTER = b"The Nimbus P5 printer prints 30 pages per minute and costs 299 euros."


# ------------------------------------------------------------ when to rewrite

@pytest.mark.parametrize(
    "question, history, expected",
    [
        ("Tell me about it", True, True),
        ("What about its price?", True, True),
        ("And the weight?", True, True),
        ("Price?", True, True),
        ("Tell me about it", False, False),  # nothing to resolve against
        ("How much does the Nimbus P5 printer cost?", True, False),  # already standalone
        ("thanks!", True, False),  # conversational, no search
    ],
)
def test_needs_rewrite(question, history, expected):
    assert needs_rewrite(question, history) is expected


def test_prompt_contains_last_turns_and_cited_documents():
    turns = [Turn("What does the Aurora X200 cost?", "It costs 1499 euros [1].", ("Laptops.txt",))]
    messages = build_messages("What about its weight?", turns)
    prompt = messages[1]["content"]
    assert "User: What does the Aurora X200 cost?" in prompt
    assert "Laptops.txt" in prompt
    assert "Follow-up question: What about its weight?" in prompt


@pytest.mark.parametrize(
    "raw, expected",
    [
        ("What is the price of the Aurora X200 laptop?", "What is the price of the Aurora X200 laptop?"),
        ('Standalone question: "Tell me about the Aurora X200"', "Tell me about the Aurora X200"),
        ("<think>hmm</think>What does the Nimbus P5 cost?\nextra line", "What does the Nimbus P5 cost?"),
        ("", None),
        ("x" * 500, None),
    ],
)
def test_clean_rewrite(raw, expected):
    assert clean_rewrite(raw, "short question") == expected


# ------------------------------------------------------------ model call settings (no DB)

def test_ollama_payload_has_no_thinking_short_output_and_keep_alive():
    payload = llm._payload([], stream=False, options={"num_predict": 32}, keep_alive="30m")
    assert payload["think"] is False
    assert payload["keep_alive"] == "30m"
    assert payload["options"]["num_predict"] == 32
    assert payload["options"]["temperature"] == settings.LLM_TEMPERATURE


def test_default_payload_is_unchanged_for_answers():
    payload = llm._payload([], stream=False)
    assert "keep_alive" not in payload and "num_predict" not in payload["options"]


@pytest.fixture
def one_turn(monkeypatch):
    async def recent_turns(db, user_id, conversation_id, limit):
        return [Turn("What does the Aurora X200 cost?", "1499 euros.", ("Laptops.txt",))]

    monkeypatch.setattr(query_rewriter, "recent_turns", recent_turns)
    monkeypatch.setattr(settings, "REWRITE_ENABLED", True)


async def test_rewrite_sends_short_kept_alive_request_and_logs_time(one_turn, monkeypatch, caplog):
    seen = {}

    async def complete(messages, retries=2, options=None, keep_alive=None):
        seen.update(retries=retries, options=options, keep_alive=keep_alive)
        return "Tell me about the Aurora X200"

    monkeypatch.setattr(llm, "complete", complete)
    caplog.set_level("INFO", logger=query_rewriter.__name__)
    result = await query_rewriter.rewrite(None, uuid.uuid4(), uuid.uuid4(), "Tell me about it")

    assert result.query == "Tell me about the Aurora X200" and result.reason == "rewritten"
    assert seen == {
        "retries": 0,
        "options": {"num_predict": settings.REWRITE_NUM_PREDICT},
        "keep_alive": settings.REWRITE_KEEP_ALIVE,
    }
    assert "Query rewrite finished: reason=rewritten took_ms=" in caplog.text


@pytest.mark.parametrize("behaviour, reason", [("slow", "timeout"), ("error", "failed"), ("empty", "unusable")])
async def test_fallback_keeps_original_question_and_is_logged(one_turn, monkeypatch, caplog, behaviour, reason):
    monkeypatch.setattr(settings, "REWRITE_TIMEOUT_MS", 50)

    async def complete(messages, **kwargs):
        if behaviour == "slow":
            await asyncio.sleep(1)
        if behaviour == "error":
            raise llm.LLMError("down")
        return ""

    monkeypatch.setattr(llm, "complete", complete)
    caplog.set_level("INFO", logger=query_rewriter.__name__)
    result = await query_rewriter.rewrite(None, uuid.uuid4(), uuid.uuid4(), "Tell me about it")

    assert result.query == "Tell me about it" and result.rewritten is False and result.reason == reason
    assert f"Query rewrite fallback: reason={reason} took_ms=" in caplog.text


def test_prompt_demands_only_the_question():
    system = build_messages("Tell me about it", [])[0]["content"]
    assert "ONLY the rewritten question" in system and "No explanation" in system


# ------------------------------------------------------------ API (PostgreSQL)

@pytest_asyncio.fixture
async def require_postgres():
    try:
        async with test_engine.connect() as conn:
            await conn.execute(text("SELECT 1"))
    except Exception as exc:  # pragma: no cover - environment dependent
        if os.getenv("CI"):
            pytest.fail(f"PostgreSQL required in CI but unreachable: {exc}")
        pytest.skip(f"PostgreSQL unreachable: {exc}")


@pytest.fixture
def chat(require_postgres, monkeypatch, chroma_client, fake_embeddings):
    """Real indexing and retrieval; fake vectors; a fake LLM that rewrites and answers."""
    monkeypatch.setattr(documents_api, "index_document", index_document)
    monkeypatch.setattr(settings, "REWRITE_ENABLED", True)
    monkeypatch.setattr(settings, "QA_MAX_DISTANCE", 1.01)
    monkeypatch.setattr(settings, "QA_MIN_EVIDENCE_CHUNKS", 1)
    monkeypatch.setattr(settings, "QA_STRONG_EVIDENCE_DISTANCE", 1.01)

    async def embed_query(text_):
        return fake_embed(text_)

    async def embed_texts(texts):
        return [fake_embed(t) for t in texts]

    monkeypatch.setattr(qa, "embed_query", embed_query)
    monkeypatch.setattr(text_similarity.embedding, "embed_texts", embed_texts)
    state = {
        "rewrite": "the Aurora X200 laptop",
        "delay": 0.0,
        "fail": False,
        "rewrite_calls": 0,
        "rewrite_prompts": [],
    }

    async def complete(messages, retries=2, **kwargs):
        user = next(
            message["content"]
            for message in reversed(messages)
            if message["role"] == "user"
        )

        if "Follow-up question:" in user:
            state["rewrite_calls"] += 1
            state["rewrite_prompts"].append(user)
            if state["fail"]:
                raise llm.LLMError("down")
            await asyncio.sleep(state["delay"])
            follow_up = re.search(r"Follow-up question: (.*)", user).group(1)
            return re.sub(
                r"\bits\b",
                f"{state['rewrite']}'s",
                re.sub(r"\bit\b", state["rewrite"], follow_up),
            )

        ctx_block = user.split("<context>\n", 1)[1].split("\n</context>", 1)[0]
        return f"{ctx_block.split(chr(10))[1].rstrip('.')} [1]."

    monkeypatch.setattr(llm, "complete", complete)
    return state


async def _upload(client, user: User, content: bytes, name: str) -> None:
    response = await client.post(
        "/api/v1/documents", headers=bearer(user), data={"visibility": "private"},
        files={"file": (name, io.BytesIO(content), "text/plain")},
    )
    assert response.status_code == 201, response.text


async def _ask(client, user: User, question: str, conversation_id=None) -> dict:
    body = {"question": question}
    if conversation_id:
        body["conversation_id"] = conversation_id
    response = await client.post("/api/v1/chat/ask", headers=bearer(user), json=body)
    assert response.status_code == 200, response.text
    return response.json()


async def _conversation(client, user: User) -> str:
    await _upload(client, user, LAPTOP, "Laptops.txt")
    await _upload(client, user, PRINTER, "Printers.txt")
    first = await _ask(client, user, "Which laptop is the Aurora X200 and what screen does the laptop have?")
    assert first["rewritten_question"] is None  # first turn: no history
    return first["conversation_id"]


async def test_tell_me_about_it_is_rewritten_from_history(chat, async_client, test_user: User):
    conversation = await _conversation(async_client, test_user)
    answer = await _ask(async_client, test_user, "Tell me about it", conversation)

    assert answer["rewritten_question"] == "Tell me about the Aurora X200 laptop"
    assert answer["sources"][0]["document_name"] == "Laptops.txt"

    detail = await async_client.get(f"/api/v1/chat/conversations/{conversation}", headers=bearer(test_user))
    questions = [m["content"] for m in detail.json()["messages"] if m["role"] == "user"]
    assert questions[-1] == "Tell me about it"  # the conversation keeps what the user typed


async def test_its_price_is_resolved_to_the_entity(chat, async_client, test_user: User):
    conversation = await _conversation(async_client, test_user)
    answer = await _ask(async_client, test_user, "What about its price?", conversation)
    assert answer["rewritten_question"] == "What about the Aurora X200 laptop's price?"
    assert answer["sources"][0]["document_name"] == "Laptops.txt"


async def test_follow_up_uses_last_three_turns_in_chronological_order(
    chat, async_client, test_user: User
):
    conversation = await _conversation(async_client, test_user)

    # Add two more standalone turns to build a three-turn history.
    second = await _ask(
        async_client, test_user,
        "How many pages per minute does the Nimbus P5 printer print?",
        conversation,
    )
    third = await _ask(
        async_client, test_user,
        "What screen size does the Aurora X200 laptop have?",
        conversation,
    )

    assert second["rewritten_question"] is None
    assert third["rewritten_question"] is None

    # This follow-up refers to the laptop introduced in an earlier turn.
    answer = await _ask(async_client, test_user, "And its weight?", conversation)

    assert answer["rewritten_question"] == "And the Aurora X200 laptop's weight?"
    assert chat["rewrite_calls"] == 1

    prompt = chat["rewrite_prompts"][-1]

    # All three previous turns must be present.
    assert "Which laptop is the Aurora X200" in prompt
    assert "How many pages per minute does the Nimbus P5 printer print?" in prompt
    assert "What screen size does the Aurora X200 laptop have?" in prompt

    # They must appear in chronological order.
    first_pos = prompt.index("Which laptop is the Aurora X200")
    second_pos = prompt.index("How many pages per minute does the Nimbus P5 printer print?")
    third_pos = prompt.index("What screen size does the Aurora X200 laptop have?")

    assert first_pos < second_pos < third_pos

    # The context should retain the cited document names.
    assert "Laptops.txt" in prompt
    assert "Printers.txt" in prompt


async def test_recent_turns_respects_limit_and_returns_oldest_first(
    chat, async_client, test_user: User
):
    conversation = await _conversation(async_client, test_user)

    questions = [
        "How many pages per minute does the Nimbus P5 printer print?",
        "What screen size does the Aurora X200 laptop have?",
    ]

    for question in questions:
        await _ask(async_client, test_user, question, conversation)

    from backend.tests.conftest import TestingSessionLocal
    from backend.app.db.rls import configure_rls_context

    async with TestingSessionLocal() as session:
        await configure_rls_context(session, test_user.id, test_user.role)
        turns = await query_rewriter.recent_turns(
            session, test_user.id, uuid.UUID(conversation), 2
        )

    assert len(turns) == 2
    assert [turn.question for turn in turns] == questions


async def test_standalone_question_skips_the_llm(chat, async_client, test_user: User):
    conversation = await _conversation(async_client, test_user)
    answer = await _ask(async_client, test_user, "How much does the Nimbus P5 printer cost?", conversation)
    assert answer["rewritten_question"] is None
    assert chat["rewrite_calls"] == 0


async def test_slow_rewrite_is_cut_off_and_original_used(chat, async_client, test_user: User, monkeypatch):
    conversation = await _conversation(async_client, test_user)
    monkeypatch.setattr(settings, "REWRITE_TIMEOUT_MS", 200)
    chat["delay"] = 5.0

    answer = await _ask(async_client, test_user, "Tell me about it", conversation)
    assert answer["rewritten_question"] is None
    assert chat["rewrite_calls"] == 1


async def test_rewrite_budget_is_under_500_ms(chat, test_user: User, monkeypatch, async_client):
    """Criterion 3 at the service level: a model slower than the budget costs at most the budget."""
    conversation = await _conversation(async_client, test_user)
    chat["delay"] = 5.0
    from backend.tests.conftest import TestingSessionLocal
    from backend.app.db.rls import configure_rls_context

    async with TestingSessionLocal() as session:
        await configure_rls_context(session, test_user.id, test_user.role)
        result = await query_rewriter.rewrite(session, test_user.id, uuid.UUID(conversation), "Tell me about it")
    assert result.reason == "timeout" and result.query == "Tell me about it"
    assert result.took_ms < 600  # 500 ms budget plus reading the history


async def test_llm_failure_uses_original_question(chat, async_client, test_user: User):
    conversation = await _conversation(async_client, test_user)
    chat["fail"] = True
    answer = await _ask(async_client, test_user, "Tell me about it", conversation)
    assert answer["rewritten_question"] is None
    assert answer["answer"]  # the question was still answered


async def test_history_of_another_user_is_never_read(chat, async_client, test_user: User, test_user_2: User):
    conversation = await _conversation(async_client, test_user)
    from backend.tests.conftest import TestingSessionLocal
    from backend.app.db.rls import configure_rls_context

    async with TestingSessionLocal() as session:
        await configure_rls_context(session, test_user_2.id, test_user_2.role)
        turns = await query_rewriter.recent_turns(session, test_user_2.id, uuid.UUID(conversation), 3)
    assert turns == []

    response = await async_client.post(
        "/api/v1/chat/ask", headers=bearer(test_user_2),
        json={"question": "Tell me about it", "conversation_id": conversation},
    )
    assert response.status_code == 404


# ------------------------------------------------------------ real model (opt-in)

@pytest.mark.skipif(os.getenv("RUN_REWRITE_MODEL") != "1", reason="set RUN_REWRITE_MODEL=1 to call Ollama")
async def test_real_model_rewrite_latency():
    turns = [Turn("What does the Aurora X200 laptop cost?", "It costs 1499 euros.", ("Laptops.txt",))]
    timings, outputs = [], []
    for question in ("Tell me about it", "What about its weight?"):
        started = time.perf_counter()
        raw = await llm.complete(build_messages(question, turns), retries=0)
        timings.append((time.perf_counter() - started) * 1000)
        outputs.append(clean_rewrite(raw, question))
    print(f"\nreal rewrite: {[round(t) for t in timings]} ms -> {outputs}")
