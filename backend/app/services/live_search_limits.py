"""Per-user limits for live search (FR-097 / AL-407).

Live search runs while the user types, so every user is limited in Redis, like uploads
(services/upload_limits.py), in fixed windows of LIVE_SEARCH_RATE_WINDOW_SECONDS:

* searches: LIVE_SEARCH_RATE_MAX_REQUESTS per window. Past it the request gets HTTP 429
  with Retry-After and is not counted. The frontend waits for a pause in typing (300 ms)
  and cancels the previous request, so normal typing stays far below the limit.
* embeddings: LIVE_SEARCH_RATE_MAX_EMBEDDINGS per window. Every query of 4 or more
  characters needs one embedding call, and those move to a paid API (AL-371). Past this
  budget the search uses keyword matching only (local, free) and says so, instead of failing.

Redis unavailable: fail closed with 503, as for uploads.
"""
from __future__ import annotations

import logging
import uuid

from fastapi import HTTPException, status
from redis.exceptions import RedisError

from backend.app.core.config import settings
from backend.app.core.redis import get_redis
from backend.app.services.upload_limits import format_wait

logger = logging.getLogger(__name__)

LIMITS_UNAVAILABLE = "Search limits cannot be checked right now. Please try again in a moment."


def _searches_key(user_id: uuid.UUID | str) -> str:
    return f"live_search_rate:searches:{user_id}"


def _embeddings_key(user_id: uuid.UUID | str) -> str:
    return f"live_search_rate:embeddings:{user_id}"


def _rule(window: int) -> str:
    """'60 searches per minute', '20 searches per 30 seconds'."""
    per = "per minute" if window == 60 else f"per {format_wait(window)}"
    return f"{settings.LIVE_SEARCH_RATE_MAX_REQUESTS} searches {per}"


async def count_live_search(user_id: uuid.UUID, *, needs_embedding: bool) -> bool:
    """Count one live search; return whether it may call the embedding API.

    Raises 429 with Retry-After past the search limit, and 503 when Redis is unavailable.
    """
    max_searches = settings.LIVE_SEARCH_RATE_MAX_REQUESTS
    max_embeddings = settings.LIVE_SEARCH_RATE_MAX_EMBEDDINGS
    count_embedding = needs_embedding and max_embeddings > 0
    if max_searches <= 0 and not count_embedding:
        return needs_embedding
    window = max(1, settings.LIVE_SEARCH_RATE_WINDOW_SECONDS)
    searches_key, embeddings_key = _searches_key(user_id), _embeddings_key(user_id)
    try:
        redis = get_redis()
        # INCR and EXPIRE NX in one transaction, so every window gets an expiry and ends.
        async with redis.pipeline(transaction=True) as pipe:
            pipe.incr(searches_key)
            pipe.expire(searches_key, window, nx=True)
            pipe.ttl(searches_key)
            if count_embedding:
                pipe.incr(embeddings_key)
                pipe.expire(embeddings_key, window, nx=True)
            counts = await pipe.execute()
        searches, ttl = int(counts[0]), int(counts[2])
        over_searches = max_searches > 0 and searches > max_searches
        over_embeddings = count_embedding and int(counts[3]) > max_embeddings
        if over_searches or over_embeddings:
            # A refused search, or an embedding that is not made, is taken off its counter.
            async with redis.pipeline(transaction=True) as pipe:
                if over_searches:
                    pipe.decr(searches_key)
                if count_embedding:
                    pipe.decr(embeddings_key)
                await pipe.execute()
    except RedisError as exc:
        logger.warning("Live search limits unavailable for user_id=%s", user_id)
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail=LIMITS_UNAVAILABLE) from exc

    if over_searches:
        retry_after = max(1, ttl) if ttl >= 0 else window
        logger.warning("Live search limit reached for user_id=%s", user_id)
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Search limit reached: {_rule(window)}. Try again in {format_wait(retry_after)}.",
            headers={"Retry-After": str(retry_after)},
        )
    if over_embeddings:
        logger.info("Live search embedding budget used for user_id=%s; keyword search only", user_id)
        return False
    return needs_embedding
