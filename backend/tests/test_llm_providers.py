"""FR-089 / AL-368: hosted answer models (Groq first, Alibaba Cloud second) with fallback.

No real API is called: httpx requests are answered by a MockTransport.
"""
from __future__ import annotations

import json
import logging

import httpx
import pytest

from backend.app.core.config import settings
from backend.app.services import llm

GROQ_KEY = "gsk_test_secret_groq"
ALIBABA_KEY = "sk-test-secret-alibaba"
MESSAGES = [{"role": "user", "content": "What is in the report?"}]


@pytest.fixture
def both_providers(monkeypatch):
    monkeypatch.setattr(settings, "LLM_PROVIDERS", "groq,alibaba")
    monkeypatch.setattr(settings, "GROQ_API_KEY", GROQ_KEY)
    monkeypatch.setattr(settings, "GROQ_API_KEYS", "")
    monkeypatch.setattr(settings, "GROQ_BASE_URL", "https://groq.test/openai/v1")
    monkeypatch.setattr(settings, "GROQ_MODEL", "groq-model")
    monkeypatch.setattr(settings, "GROQ_REASONING_EFFORT", "none")
    monkeypatch.setattr(settings, "GROQ_FALLBACK_MODELS", "")  # extra Groq models: own tests
    monkeypatch.setattr(settings, "ALIBABA_API_KEY", ALIBABA_KEY)
    monkeypatch.setattr(settings, "ALIBABA_BASE_URL", "https://alibaba.test/compatible-mode/v1")
    monkeypatch.setattr(settings, "ALIBABA_MODEL", "qwen-test")


@pytest.fixture
def no_sleep(monkeypatch):
    async def instant(_seconds):
        return None
    monkeypatch.setattr(llm.asyncio, "sleep", instant)


def route(monkeypatch, handler):
    """Send every httpx request made by llm.py to `handler`; returns the list of requests."""
    seen: list[httpx.Request] = []
    real_client = httpx.AsyncClient

    def recording(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return handler(request)

    def client(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(recording)
        return real_client(*args, **kwargs)

    monkeypatch.setattr(llm.httpx, "AsyncClient", client)
    return seen


def answer(text: str) -> httpx.Response:
    return httpx.Response(200, json={"choices": [{"message": {"role": "assistant", "content": text}}]})


def sse(*pieces: str, done: bool = True) -> httpx.Response:
    lines = [f"data: {json.dumps({'choices': [{'delta': {'content': p}}]})}" for p in pieces]
    if done:
        lines.append("data: [DONE]")
    return httpx.Response(200, text="\n\n".join(lines) + "\n\n",
                          headers={"content-type": "text/event-stream"})


def host(request: httpx.Request) -> str:
    return request.url.host.split(".")[0]


# ------------------------------------------------------------------ provider chain

def test_chain_is_groq_then_alibaba(both_providers):
    assert [(p.name, p.model) for p in llm.providers()] == [("groq", "groq-model"), ("alibaba", "qwen-test")]


def test_provider_without_key_is_skipped(both_providers, monkeypatch):
    monkeypatch.setattr(settings, "GROQ_API_KEY", "")
    assert [p.name for p in llm.providers()] == ["alibaba"]


def test_unknown_provider_is_ignored(both_providers, monkeypatch):
    monkeypatch.setattr(settings, "LLM_PROVIDERS", "groq, mystery ,alibaba")
    assert [p.name for p in llm.providers()] == ["groq", "alibaba"]


def test_api_key_is_not_in_provider_repr(both_providers):
    assert GROQ_KEY not in repr(llm.providers())


async def test_no_configured_provider_raises_user_safe_error(both_providers, monkeypatch):
    monkeypatch.setattr(settings, "GROQ_API_KEY", "")
    monkeypatch.setattr(settings, "ALIBABA_API_KEY", "")
    with pytest.raises(llm.LLMError) as info:
        await llm.complete(MESSAGES)
    assert str(info.value) == llm.UNAVAILABLE


# ------------------------------------------------------------------ complete()

async def test_groq_answers_first(both_providers, monkeypatch):
    seen = route(monkeypatch, lambda request: answer("From Groq"))
    assert await llm.complete(MESSAGES, options={"num_predict": 32}) == "From Groq"

    assert len(seen) == 1
    request = seen[0]
    assert str(request.url) == "https://groq.test/openai/v1/chat/completions"
    assert request.headers["authorization"] == f"Bearer {GROQ_KEY}"
    body = json.loads(request.content)
    assert body["model"] == "groq-model"
    assert body["messages"] == MESSAGES
    assert body["stream"] is False
    assert body["max_tokens"] == 32  # Ollama-style num_predict mapped for the API
    assert body["temperature"] == settings.LLM_TEMPERATURE


async def test_groq_server_errors_are_retried_then_alibaba_answers(both_providers, monkeypatch, no_sleep):
    def handler(request):
        return httpx.Response(503) if host(request) == "groq" else answer("From Alibaba")
    seen = route(monkeypatch, handler)

    assert await llm.complete(MESSAGES, retries=2) == "From Alibaba"
    assert [host(r) for r in seen] == ["groq", "groq", "groq", "alibaba"]
    assert seen[-1].headers["authorization"] == f"Bearer {ALIBABA_KEY}"
    assert json.loads(seen[-1].content)["model"] == "qwen-test"


async def test_reasoning_effort_goes_to_groq_only(both_providers, monkeypatch, no_sleep):
    def handler(request):
        return httpx.Response(503) if host(request) == "groq" else answer("ok")
    seen = route(monkeypatch, handler)
    await llm.complete(MESSAGES, retries=0)

    groq_body, alibaba_body = (json.loads(r.content) for r in seen)
    assert groq_body["reasoning_effort"] == "none"
    assert "reasoning_effort" not in alibaba_body


async def test_empty_reasoning_effort_is_not_sent(both_providers, monkeypatch):
    monkeypatch.setattr(settings, "GROQ_REASONING_EFFORT", "")
    seen = route(monkeypatch, lambda request: answer("ok"))
    await llm.complete(MESSAGES)
    assert "reasoning_effort" not in json.loads(seen[0].content)


async def test_rate_limit_falls_back(both_providers, monkeypatch, no_sleep):
    def handler(request):
        return httpx.Response(429) if host(request) == "groq" else answer("From Alibaba")
    route(monkeypatch, handler)
    assert await llm.complete(MESSAGES, retries=0) == "From Alibaba"


async def test_bad_key_goes_to_next_provider_without_retrying(both_providers, monkeypatch, no_sleep):
    def handler(request):
        if host(request) == "groq":
            return httpx.Response(401, json={"error": {"message": "Invalid API Key"}})
        return answer("From Alibaba")
    seen = route(monkeypatch, handler)

    assert await llm.complete(MESSAGES, retries=2) == "From Alibaba"
    assert [host(r) for r in seen] == ["groq", "alibaba"]


async def test_timeout_falls_back(both_providers, monkeypatch, no_sleep):
    def handler(request):
        if host(request) == "groq":
            raise httpx.ReadTimeout("slow", request=request)
        return answer("From Alibaba")
    route(monkeypatch, handler)
    assert await llm.complete(MESSAGES, retries=0) == "From Alibaba"


async def test_unreadable_response_falls_back(both_providers, monkeypatch):
    def handler(request):
        return httpx.Response(200, text="not json") if host(request) == "groq" else answer("ok")
    route(monkeypatch, handler)
    assert await llm.complete(MESSAGES) == "ok"


async def test_all_providers_at_daily_limit_says_so(both_providers, monkeypatch, no_sleep):
    route(monkeypatch, lambda request: httpx.Response(
        429, json={"error": {"message": "Rate limit reached on requests per day (RPD): Limit 100, Used 100"}}))
    with pytest.raises(llm.LLMError) as info:
        await llm.complete(MESSAGES, retries=0)
    assert str(info.value) == llm.DAILY_LIMIT
    with pytest.raises(llm.LLMError) as info:
        "".join([p async for p in llm.stream(MESSAGES)])
    assert str(info.value) == llm.DAILY_LIMIT


async def test_all_providers_briefly_rate_limited_says_busy(both_providers, monkeypatch, no_sleep):
    route(monkeypatch, lambda request: httpx.Response(429, json={"error": {"message": "requests per minute"}}))
    with pytest.raises(llm.LLMError) as info:
        await llm.complete(MESSAGES, retries=0)
    assert str(info.value) == llm.BUSY


async def test_limit_on_one_provider_and_outage_on_another_is_unavailable(both_providers, monkeypatch, no_sleep):
    def handler(request):
        if host(request) == "groq":
            return httpx.Response(429, json={"error": {"message": "requests per day"}})
        return httpx.Response(500, text="Traceback: secret internals")
    route(monkeypatch, handler)
    with pytest.raises(llm.LLMError) as info:
        await llm.complete(MESSAGES, retries=0)
    assert str(info.value) == llm.UNAVAILABLE
    assert "secret" not in str(info.value)


async def test_all_providers_down_raises_user_safe_error(both_providers, monkeypatch, no_sleep):
    route(monkeypatch, lambda request: httpx.Response(500, text="Traceback: secret internals"))
    with pytest.raises(llm.LLMError) as info:
        await llm.complete(MESSAGES, retries=1)
    assert str(info.value) == llm.UNAVAILABLE


async def test_keys_and_prompts_never_logged(both_providers, monkeypatch, no_sleep, caplog):
    def handler(request):
        if host(request) == "groq":
            return httpx.Response(401, json={"error": {"message": "Invalid API Key"}})
        return answer("From Alibaba")
    route(monkeypatch, handler)

    with caplog.at_level(logging.DEBUG, logger=llm.__name__):
        await llm.complete(MESSAGES)
    logged = caplog.text
    assert "groq" in logged and "Invalid API Key" in logged  # useful for the operator
    for secret in (GROQ_KEY, ALIBABA_KEY, MESSAGES[0]["content"], "From Alibaba"):
        assert secret not in logged


# ------------------------------------------------------------------ stream()

async def test_stream_reads_server_sent_events(both_providers, monkeypatch):
    seen = route(monkeypatch, lambda request: sse("The report ", "covers Q3."))
    pieces = [piece async for piece in llm.stream(MESSAGES)]
    assert pieces == ["The report ", "covers Q3."]
    assert json.loads(seen[0].content)["stream"] is True


async def test_stream_falls_back_before_first_piece(both_providers, monkeypatch):
    def handler(request):
        return httpx.Response(503) if host(request) == "groq" else sse("From ", "Alibaba")
    seen = route(monkeypatch, handler)

    assert "".join([p async for p in llm.stream(MESSAGES)]) == "From Alibaba"
    assert [host(r) for r in seen] == ["groq", "alibaba"]


async def test_stream_is_not_stitched_from_two_models(both_providers, monkeypatch):
    def handler(request):
        if host(request) == "groq":  # one good piece, then garbage
            return httpx.Response(200, text='data: {"choices":[{"delta":{"content":"Half"}}]}\n\ndata: {broken\n\n')
        return sse("Should not appear")
    seen = route(monkeypatch, handler)

    pieces = []
    with pytest.raises(llm.LLMError):
        async for piece in llm.stream(MESSAGES):
            pieces.append(piece)
    assert pieces == ["Half"]
    assert [host(r) for r in seen] == ["groq"]


async def test_stream_error_event_falls_back(both_providers, monkeypatch):
    def handler(request):
        if host(request) == "groq":
            return httpx.Response(200, text='data: {"error": {"message": "overloaded"}}\n\n')
        return sse("ok")
    route(monkeypatch, handler)
    assert [p async for p in llm.stream(MESSAGES)] == ["ok"]


async def test_stream_all_down_raises(both_providers, monkeypatch):
    route(monkeypatch, lambda request: httpx.Response(502))
    with pytest.raises(llm.LLMError):
        [p async for p in llm.stream(MESSAGES)]


# ------------------------------------------------------------------ local Ollama still works

async def test_ollama_can_still_be_listed_for_offline_work(monkeypatch):
    monkeypatch.setattr(settings, "LLM_PROVIDERS", "ollama")
    monkeypatch.setattr(settings, "OLLAMA_BASE_URL", "http://ollama.test:11434")
    seen = route(monkeypatch, lambda request: httpx.Response(200, json={"message": {"content": "local"}}))

    assert await llm.complete(MESSAGES, options={"num_predict": 8}, keep_alive="5m") == "local"
    assert str(seen[0].url) == "http://ollama.test:11434/api/chat"
    body = json.loads(seen[0].content)
    assert body["keep_alive"] == "5m" and body["options"]["num_predict"] == 8
    assert "authorization" not in seen[0].headers


# ------------------------------------------------------------------ shared HTTP client pool

async def test_shared_client_reused_and_recreated_after_close(both_providers, monkeypatch):
    created: list[httpx.AsyncClient] = []
    real_client = httpx.AsyncClient

    def tracking_client(*args, **kwargs):
        kwargs["transport"] = httpx.MockTransport(lambda request: answer("pooled"))
        client = real_client(*args, **kwargs)
        created.append(client)
        return client

    monkeypatch.setattr(llm.httpx, "AsyncClient", tracking_client)
    await llm.close_client()

    assert await llm.complete(MESSAGES) == "pooled"
    assert await llm.complete(MESSAGES) == "pooled"
    assert len(created) == 1
    assert not created[0].is_closed

    await llm.close_client()
    assert created[0].is_closed

    assert await llm.complete(MESSAGES) == "pooled"
    assert len(created) == 2
    assert created[1] is not created[0]
    assert not created[1].is_closed

    await llm.close_client()
    assert created[1].is_closed


# ------------------------------------------------------------------ multi-key Groq fallback

def test_groq_multiple_keys_listed_in_order_and_deduplicated(both_providers, monkeypatch):
    monkeypatch.setattr(settings, "GROQ_API_KEY", "gsk_primary")
    monkeypatch.setattr(settings, "GROQ_API_KEYS", "gsk_primary, gsk_backup, , gsk_backup")
    chain = llm.providers()
    assert [(p.name, p.api_key) for p in chain] == [
        ("groq", "gsk_primary"),
        ("groq", "gsk_backup"),
        ("alibaba", ALIBABA_KEY),
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize("status_code", [401, 429])
async def test_groq_falls_back_to_second_key_on_error(both_providers, no_sleep, monkeypatch, status_code):
    monkeypatch.setattr(settings, "GROQ_API_KEY", "gsk_bad_or_limited")
    monkeypatch.setattr(settings, "GROQ_API_KEYS", "gsk_valid_backup")
    monkeypatch.setattr(settings, "ALIBABA_API_KEY", "")

    def handler(request: httpx.Request) -> httpx.Response:
        if request.headers["Authorization"] == "Bearer gsk_bad_or_limited":
            return httpx.Response(status_code, json={"error": {"message": "key failed"}})
        return answer("from backup key")

    seen = route(monkeypatch, handler)
    result = await llm.complete(MESSAGES, retries=0)
    assert result == "from backup key"
    assert [r.headers["Authorization"] for r in seen] == [
        "Bearer gsk_bad_or_limited",
        "Bearer gsk_valid_backup",
    ]

# ------------------------------------------------------------------ extra Groq models

@pytest.fixture
def groq_fallback(both_providers, monkeypatch):
    monkeypatch.setattr(settings, "GROQ_FALLBACK_MODELS", "openai/gpt-oss-120b, groq-model")
    monkeypatch.setattr(settings, "GROQ_FALLBACK_REASONING_EFFORT", "low")


def model_of(request: httpx.Request) -> str:
    return json.loads(request.content)["model"]


def test_extra_groq_models_come_after_groq_model_and_before_alibaba(groq_fallback):
    chain = [(p.name, p.model, p.fallback) for p in llm.providers()]
    assert chain == [  # the primary model listed again is not added twice
        ("groq", "groq-model", False),
        ("groq", "openai/gpt-oss-120b", True),
        ("alibaba", "qwen-test", False),
    ]


async def test_groq_limit_switches_to_the_extra_groq_model(groq_fallback, monkeypatch, no_sleep):
    def handler(request):
        if model_of(request) == "groq-model":
            return httpx.Response(429, json={"error": {"message": "Rate limit reached for requests per day"}})
        return answer("From gpt-oss")
    seen = route(monkeypatch, handler)

    assert await llm.complete(MESSAGES, retries=0, model="groq-model") == "From gpt-oss"
    bodies = [json.loads(r.content) for r in seen]
    assert [b["model"] for b in bodies] == ["groq-model", "openai/gpt-oss-120b"]
    assert bodies[0]["reasoning_effort"] == "none"
    assert bodies[1]["reasoning_effort"] == "low"  # gpt-oss has no "none" level


async def test_stream_switches_to_the_extra_groq_model(groq_fallback, monkeypatch):
    def handler(request):
        if model_of(request) == "groq-model":
            return httpx.Response(429)
        return sse("Leave is 20 days ", "【", "1", "】.")
    route(monkeypatch, handler)

    assert "".join([p async for p in llm.stream(MESSAGES)]) == "Leave is 20 days [1]."


def test_wide_citation_markers_are_normalized():
    assert llm.normalize_markers("Yes 【1】 and 【2, 3】.") == "Yes [1] and [2, 3]."
    assert llm.normalize_markers("No markers [1].") == "No markers [1]."


def test_marker_stream_holds_a_split_marker_and_releases_plain_brackets():
    stream = llm._MarkerStream()
    assert stream.feed("Answer 【") == "Answer "
    assert stream.feed("12") == ""
    assert stream.feed("】 done") == "[12] done"
    assert stream.feed("odd 【 bracket") == "odd "
    assert stream.flush() == "【 bracket"


async def test_complete_normalizes_wide_markers(both_providers, monkeypatch):
    route(monkeypatch, lambda request: answer("Twenty days 【1】."))
    assert await llm.complete(MESSAGES) == "Twenty days [1]."


async def test_bad_json_generation_is_retried_once_on_the_same_model(groq_fallback, monkeypatch, no_sleep):
    calls = {"n": 0}

    def handler(request):
        calls["n"] += 1
        if calls["n"] == 1:
            return httpx.Response(400, json={"error": {"message": "Failed to generate JSON. Please adjust your prompt."}})
        return answer('{"intent": "document_query"}')
    seen = route(monkeypatch, handler)

    out = await llm.complete(MESSAGES, retries=0, format={"type": "object"})
    assert out == '{"intent": "document_query"}'
    assert [model_of(r) for r in seen] == ["groq-model", "groq-model"]


async def test_bad_json_is_retried_only_once_then_the_next_model_answers(groq_fallback, monkeypatch, no_sleep):
    def handler(request):
        if model_of(request) == "groq-model":
            return httpx.Response(400, json={"error": {"message": "Failed to validate JSON"}})
        return answer('{"intent": "conversational"}')
    seen = route(monkeypatch, handler)

    await llm.complete(MESSAGES, retries=0, format={"type": "object"})
    assert [model_of(r) for r in seen] == ["groq-model", "groq-model", "openai/gpt-oss-120b"]


async def test_extra_groq_model_gets_room_for_its_reasoning(groq_fallback, monkeypatch, no_sleep):
    monkeypatch.setattr(settings, "GROQ_FALLBACK_MIN_TOKENS", 512)

    def handler(request):
        return httpx.Response(429) if model_of(request) == "groq-model" else answer("ok")
    seen = route(monkeypatch, handler)

    await llm.complete(MESSAGES, retries=0, options={"num_predict": 128})
    assert [json.loads(r.content)["max_tokens"] for r in seen] == [128, 512]


async def test_router_override_to_another_groq_model_gets_its_settings(groq_fallback, monkeypatch, no_sleep):
    # ROUTER_LLM_MODEL=openai/gpt-oss-20b: Groq rejects reasoning_effort "none" for gpt-oss.
    monkeypatch.setattr(settings, "GROQ_FALLBACK_MIN_TOKENS", 512)
    seen = route(monkeypatch, lambda request: answer('{"intent": "document_query"}'))

    await llm.complete(MESSAGES, retries=0, options={"num_predict": 128}, model="openai/gpt-oss-20b")
    body = json.loads(seen[0].content)
    assert body["model"] == "openai/gpt-oss-20b"
    assert body["reasoning_effort"] == "low"
    assert body["max_tokens"] == 512


async def test_override_naming_the_primary_model_keeps_primary_settings(groq_fallback, monkeypatch):
    seen = route(monkeypatch, lambda request: answer("ok"))

    await llm.complete(MESSAGES, retries=0, options={"num_predict": 32}, model="groq-model")
    body = json.loads(seen[0].content)
    assert body["reasoning_effort"] == "none"
    assert body["max_tokens"] == 32
