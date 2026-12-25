"""Answer model client (FR-031 / AL-294, FR-089 / AL-368): hosted APIs with automatic fallback.

Providers are tried in `settings.LLM_PROVIDERS` order (default: Groq, then Alibaba Cloud Model
Studio). Both speak the OpenAI chat-completions protocol. "ollama" is the local model, kept as
an option for offline work; the hosted APIs replaced it because local models made laptops lag.

Fallback rules:
- a provider without an API key is skipped;
- network errors, timeouts, HTTP 429 and 5xx are retried on the same provider (`retries`),
  then the next provider is tried;
- other HTTP errors (401 bad key, 404 unknown model, 400) go to the next provider at once;
- a stream switches provider only before its first piece of text: a half-written answer is
  never stitched together from two models;
- Groq models in `GROQ_FALLBACK_MODELS` are tried after `GROQ_MODEL`, before the next
  provider (each Groq model has its own rate and daily limits).

Privacy: with a hosted provider, the question and the retrieved passages leave this server.
Prompts, answers and API keys are never logged. All failures surface as LLMError with a
message that is safe to show to users.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import time
from dataclasses import dataclass, field
from typing import AsyncIterator, Optional, Sequence

import httpx

from backend.app.core.config import settings

logger = logging.getLogger(__name__)

UNAVAILABLE = "The answer service is unavailable right now. Please try again in a moment."
# Shown when every provider refused because of usage limits, so users know waiting will help.
DAILY_LIMIT = (
    "The AI assistant has reached its daily usage limit, so it cannot answer right now. "
    "Please try again later."
)
BUSY = "The AI assistant is busy right now. Please wait a minute and try again."


def _failure_message(reasons: Sequence[str]) -> str:
    """User-safe message for 'every provider failed', telling limits apart from outages."""
    if reasons and all(r.startswith("HTTP 429") for r in reasons):
        lowered = " ".join(reasons).lower()
        return DAILY_LIMIT if ("per day" in lowered or "(rpd)" in lowered) else BUSY
    return UNAVAILABLE


class LLMError(RuntimeError):
    """User-safe failure of the answer model."""


class _ProviderFailed(Exception):
    """This provider could not answer; the next one in the chain may."""


@dataclass(frozen=True)
class Provider:
    name: str
    kind: str  # "openai" (OpenAI-compatible API) or "ollama"
    base_url: str
    model: str
    api_key: str = field(default="", repr=False)
    fallback: bool = False  # an extra Groq model (GROQ_FALLBACK_MODELS)


def _groq_api_keys() -> list[str]:
    """Return configured Groq API keys in fallback order, deduplicated."""
    raw = ",".join([settings.GROQ_API_KEY or "", getattr(settings, "GROQ_API_KEYS", "") or ""])
    keys: list[str] = []
    for part in raw.split(","):
        key = part.strip()
        if key and key not in keys:
            keys.append(key)
    return keys


def providers() -> list[Provider]:
    """The configured providers in fallback order, skipping hosted ones without a key."""
    chain: list[Provider] = []
    for name in (part.strip().lower() for part in settings.LLM_PROVIDERS.split(",")):
        if not name:
            continue
        if name == "groq":
            base_url = settings.GROQ_BASE_URL.rstrip("/")
            keys = _groq_api_keys()
            for key in keys:
                chain.append(Provider("groq", "openai", base_url, settings.GROQ_MODEL, key))
            if keys:
                for extra in _groq_fallback_models():
                    chain.append(Provider("groq", "openai", base_url, extra, keys[0], fallback=True))
        elif name == "alibaba":
            if settings.ALIBABA_API_KEY:
                chain.append(Provider("alibaba", "openai", settings.ALIBABA_BASE_URL.rstrip("/"),
                                      settings.ALIBABA_MODEL, settings.ALIBABA_API_KEY))
        elif name == "ollama":
            chain.append(Provider("ollama", "ollama", settings.OLLAMA_BASE_URL.rstrip("/"),
                                  settings.LLM_MODEL))
        else:
            logger.warning("Unknown LLM provider %r in LLM_PROVIDERS; ignored", name)
    return chain


def _groq_fallback_models() -> list[str]:
    seen = {settings.GROQ_MODEL}
    models = []
    for name in (part.strip() for part in settings.GROQ_FALLBACK_MODELS.split(",")):
        if name and name not in seen:
            seen.add(name)
            models.append(name)
    return models


# gpt-oss writes citation markers as 【1】; the rest of the pipeline reads [1].
_WIDE_MARKER = re.compile(r"【\s*(\d+(?:\s*[,،]\s*\d+)*)\s*】")


def normalize_markers(text: str) -> str:
    return _WIDE_MARKER.sub(lambda m: f"[{m.group(1)}]", text) if "【" in text else text


class _MarkerStream:
    """Normalizes 【n】 in streamed text, holding back a marker split across pieces."""

    _MAX_HELD = 16

    def __init__(self) -> None:
        self._held = ""

    def feed(self, piece: str) -> str:
        text = self._held + piece
        self._held = ""
        start = text.rfind("【")
        if start != -1 and "】" not in text[start:] and len(text) - start <= self._MAX_HELD:
            text, self._held = text[:start], text[start:]
        return normalize_markers(text)

    def flush(self) -> str:
        text, self._held = self._held, ""
        return normalize_markers(text)
def _primary_provider_name() -> Optional[str]:
    """The first known provider listed in LLM_PROVIDERS (even if skipped for a missing key)."""
    for part in settings.LLM_PROVIDERS.split(","):
        name = part.strip().lower()
        if name in {"groq", "alibaba", "ollama"}:
            return name
    return None


def _chain_or_fail() -> list[Provider]:
    chain = providers()
    if not chain:
        logger.error(
            "No answer model configured: set GROQ_API_KEY and/or ALIBABA_API_KEY "
            "(LLM_PROVIDERS=%r)", settings.LLM_PROVIDERS,
        )
        raise LLMError(UNAVAILABLE)
    return chain


# ------------------------------------------------------------------ request building

def _payload(
    messages: Sequence[dict[str, str]],
    stream: bool,
    options: Optional[dict] = None,
    keep_alive: Optional[str] = None,
    format: Optional[dict | str] = None,
    model: Optional[str] = None,
) -> dict:
    """Ollama /api/chat request body."""
    payload = {
        "model": model or settings.LLM_MODEL,
        "messages": list(messages),
        "stream": stream,
        "think": False,  # qwen3: no hidden reasoning block, straight to the answer
        "options": {"temperature": settings.LLM_TEMPERATURE, **(options or {})},
    }
    if keep_alive is not None:
        payload["keep_alive"] = keep_alive  # how long Ollama keeps the model loaded afterwards
    if format is not None:
        payload["format"] = format  # Ollama structured output (JSON schema or "json")
    return payload


def _openai_payload(
    provider: Provider,
    messages: Sequence[dict[str, str]],
    stream: bool,
    options: Optional[dict] = None,
    format: Optional[dict | str] = None,
    model: Optional[str] = None,
) -> dict:
    """OpenAI-compatible /chat/completions body. Ollama-style `num_predict` maps to max_tokens."""
    opts = options or {}
    used_model = model or provider.model
    # Settings follow the model actually sent, not the provider slot: an extra Groq model,
    # or another Groq model named by an override such as ROUTER_LLM_MODEL=openai/gpt-oss-20b,
    # gets the extra-model settings (gpt-oss rejects reasoning_effort "none" with a 400).
    other_groq_model = provider.name == "groq" and (
        provider.fallback or used_model != settings.GROQ_MODEL
    )
    payload = {
        "model": used_model,
        "messages": list(messages),
        "stream": stream,
        "temperature": opts.get("temperature", settings.LLM_TEMPERATURE),
    }
    if "num_predict" in opts:
        payload["max_tokens"] = opts["num_predict"]
        if other_groq_model:
            # Reasoning tokens count toward max_tokens: a short router or rewrite budget
            # would be spent on gpt-oss's hidden reasoning and come back cut off.
            payload["max_tokens"] = max(opts["num_predict"], settings.GROQ_FALLBACK_MIN_TOKENS)
    if provider.name == "groq":
        # Reasoning tokens count toward max_tokens: a short rewrite budget would come back empty.
        effort = (
            settings.GROQ_FALLBACK_REASONING_EFFORT if other_groq_model
            else settings.GROQ_REASONING_EFFORT
        )
        if effort:
            payload["reasoning_effort"] = effort
    if format is not None:
        # Both Groq and Alibaba DashScope support json_object mode universally; callers
        # validate the exact schema in Python (e.g. query_intent.parse_router_response).
        payload["response_format"] = {"type": "json_object"}
    return payload


def _request(
    provider: Provider,
    messages: Sequence[dict[str, str]],
    stream: bool,
    options: Optional[dict] = None,
    keep_alive: Optional[str] = None,
    format: Optional[dict | str] = None,
    model: Optional[str] = None,
) -> tuple[str, dict, dict]:
    """URL, headers and JSON body for one call to `provider`."""
    if provider.kind == "ollama":
        return (
            f"{provider.base_url}/api/chat",
            {},
            _payload(messages, stream, options, keep_alive, format=format, model=model),
        )
    headers = {"Authorization": f"Bearer {provider.api_key}"}
    return (
        f"{provider.base_url}/chat/completions",
        headers,
        _openai_payload(provider, messages, stream, options, format=format, model=model),
    )
_CLIENT_LIMITS = httpx.Limits(max_keepalive_connections=20, max_connections=50)
_shared_client: Optional[httpx.AsyncClient] = None
_shared_client_loop: Optional[asyncio.AbstractEventLoop] = None


def _timeout() -> httpx.Timeout:
    return httpx.Timeout(settings.LLM_TIMEOUT_SECONDS, connect=10.0)


def _get_client() -> httpx.AsyncClient:
    """Return a lazy, event-loop-safe shared AsyncClient with connection pooling."""
    global _shared_client, _shared_client_loop
    loop = asyncio.get_running_loop()
    if _shared_client is None or _shared_client.is_closed or _shared_client_loop is not loop:
        _shared_client = httpx.AsyncClient(timeout=_timeout(), limits=_CLIENT_LIMITS)
        _shared_client_loop = loop
    return _shared_client


async def close_client() -> None:
    """Close and clear the shared HTTP client pool for clean shutdown."""
    global _shared_client, _shared_client_loop
    client = _shared_client
    _shared_client = None
    _shared_client_loop = None
    if client is not None and not client.is_closed:
        await client.aclose()


def _is_transient(status_code: int) -> bool:
    return status_code == 429 or status_code >= 500


def _is_bad_json(status_code: int, reason: str) -> bool:
    """Groq's JSON mode sometimes rejects one generation ("Failed to generate JSON"):
    the same request usually succeeds at once, so it is retried one time."""
    return status_code == 400 and "json" in reason.lower()


def _error_detail(response: httpx.Response) -> str:
    """Short provider error message (e.g. 'model not found'), never the request or a key."""
    try:
        error = response.json().get("error")
        message = error.get("message") if isinstance(error, dict) else error
    except (ValueError, AttributeError):
        message = None
    detail = f"HTTP {response.status_code}"
    return f"{detail}: {str(message)[:200]}" if message else detail


def _content(provider: Provider, data: dict) -> str:
    if provider.kind == "ollama":
        return (data.get("message") or {}).get("content", "")
    return normalize_markers(data["choices"][0]["message"].get("content") or "")


# ------------------------------------------------------------------ whole answer

async def _complete_with(
    provider: Provider,
    messages: Sequence[dict[str, str]],
    retries: int,
    options: Optional[dict],
    keep_alive: Optional[str],
    format: Optional[dict | str] = None,
    model: Optional[str] = None,
) -> str:
    url, headers, body = _request(
        provider, messages, False, options, keep_alive, format=format, model=model
    )
    reason = "no attempt made"
    client = _get_client()
    json_retry_left = format is not None
    attempt = 0
    while attempt <= retries:
        try:
            response = await client.post(url, headers=headers, json=body, timeout=_timeout())
        except (httpx.ConnectError, httpx.TimeoutException) as exc:
            reason = type(exc).__name__
        except httpx.HTTPError as exc:
            raise _ProviderFailed(type(exc).__name__) from exc
        else:
            if response.status_code == 200:
                try:
                    return _content(provider, response.json())
                except (ValueError, KeyError, IndexError, TypeError, AttributeError) as exc:
                    raise _ProviderFailed("unreadable response") from exc
            reason = _error_detail(response)
            if json_retry_left and _is_bad_json(response.status_code, reason):
                json_retry_left = False
                continue  # one immediate retry, not counted against `retries`
            if not _is_transient(response.status_code):
                raise _ProviderFailed(reason)  # bad key, unknown model, bad request
        if attempt < retries:
            await asyncio.sleep(0.5 * 2**attempt)
        attempt += 1
    raise _ProviderFailed(reason)


async def complete(
    messages: Sequence[dict[str, str]],
    retries: int = 2,
    options: Optional[dict] = None,
    keep_alive: Optional[str] = None,
    format: Optional[dict | str] = None,
    model: Optional[str] = None,
) -> str:
    """Whole answer in one response from the first provider that succeeds.

    `options`: temperature and Ollama-style num_predict (max tokens). `keep_alive` only
    matters for Ollama. `format`: structured JSON output (mapped to `response_format`
    `{"type": "json_object"}` for OpenAI-compatible providers and `format` for Ollama).
    `model`: optional override applied only to the intended primary provider in
    `settings.LLM_PROVIDERS`; fallback providers always use their own configured model.
    `retries` applies per provider, for transient failures.
    """
    chain = _chain_or_fail()
    primary_name = _primary_provider_name()
    reasons: list[str] = []
    for index, provider in enumerate(chain):
        # The override names a model of the primary provider: the extra Groq models keep theirs.
        provider_model = (
            model if (model and provider.name == primary_name and not provider.fallback) else None
        )
        used_model = provider_model or provider.model
        started = time.perf_counter()
        try:
            text = await _complete_with(
                provider,
                messages,
                retries,
                options,
                keep_alive,
                format=format,
                model=provider_model,
            )
        except _ProviderFailed as exc:
            reasons.append(str(exc))
            more = index + 1 < len(chain)
            logger.warning("LLM provider %s (%s) failed: %s%s", provider.name, used_model,
                           exc, "; trying the next provider" if more else "")
            continue
        logger.info("LLM answer from %s (%s) in %.0f ms%s", provider.name, used_model,
                    (time.perf_counter() - started) * 1000, " (fallback)" if index else "")
        return text
    raise LLMError(_failure_message(reasons))


# ------------------------------------------------------------------ streaming

def _stream_piece(provider: Provider, line: str) -> tuple[str, bool]:
    """(text, finished) for one line of a streamed response."""
    line = line.strip()
    if not line:
        return "", False
    if provider.kind == "ollama":  # newline-delimited JSON
        data = json.loads(line)
        return (data.get("message") or {}).get("content", ""), bool(data.get("done"))
    if not line.startswith("data:"):  # server-sent events: comments, event names, keep-alives
        return "", False
    data_text = line[len("data:"):].strip()
    if data_text == "[DONE]":
        return "", True
    data = json.loads(data_text)
    if data.get("error"):
        raise _ProviderFailed("error in stream")
    choices = data.get("choices") or []
    if not choices:
        return "", False
    return (choices[0].get("delta") or {}).get("content") or "", False


async def _stream_with(
    provider: Provider,
    messages: Sequence[dict[str, str]],
    retries: int = 2,
) -> AsyncIterator[str]:
    url, headers, body = _request(provider, messages, True)
    client = _get_client()
    reason = "no attempt made"
    for attempt in range(retries + 1):
        started = False
        markers = _MarkerStream()
        try:
            async with client.stream("POST", url, headers=headers, json=body, timeout=_timeout()) as response:
                if response.status_code != 200:
                    await response.aread()
                    reason = _error_detail(response)
                    if not _is_transient(response.status_code):
                        raise _ProviderFailed(reason)
                else:
                    async for line in response.aiter_lines():
                        piece, finished = _stream_piece(provider, line)
                        piece = markers.feed(piece) if piece else ""
                        if piece:
                            started = True
                            yield piece
                        if finished:
                            break
                    rest = markers.flush()
                    if rest:
                        yield rest
                    return
        except _ProviderFailed:
            raise
        except (httpx.ConnectError, httpx.TimeoutException) as exc:
            if started:
                raise _ProviderFailed(type(exc).__name__) from exc
            reason = type(exc).__name__
        except (httpx.HTTPError, ValueError) as exc:
            raise _ProviderFailed(type(exc).__name__) from exc
        if attempt < retries:
            await asyncio.sleep(0.5 * 2**attempt)
    raise _ProviderFailed(reason)


async def stream(messages: Sequence[dict[str, str]]) -> AsyncIterator[str]:
    """Answer text piece by piece from the first provider that starts answering."""
    chain = _chain_or_fail()
    reasons: list[str] = []
    for index, provider in enumerate(chain):
        started_output = False
        try:
            async for piece in _stream_with(
                provider,
                messages,
                retries=2 if index == len(chain) - 1 else 0,
            ):
                started_output = True
                yield piece
        except _ProviderFailed as exc:
            if started_output:
                logger.warning("LLM stream from %s interrupted: %s", provider.name, exc)
                raise LLMError(UNAVAILABLE) from exc
            reasons.append(str(exc))
            more = index + 1 < len(chain)
            logger.warning("LLM provider %s (%s) failed to stream: %s%s", provider.name,
                           provider.model, exc, "; trying the next provider" if more else "")
            continue
        if index:
            logger.info("LLM stream answered by fallback provider %s (%s)",
                        provider.name, provider.model)
        return
    raise LLMError(_failure_message(reasons))
