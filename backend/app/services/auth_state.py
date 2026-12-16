"""Redis-backed auth state: JWT token blacklist (FR-003).

Fails closed. If Redis cannot be reached, callers get `AuthStateUnavailableError`
and must refuse the request (503) instead of skipping the check.
"""
from __future__ import annotations

import hashlib
import time

from redis.exceptions import RedisError

from backend.app.core.redis import get_redis

BLACKLIST_PREFIX = "auth:blacklist:"


class AuthStateUnavailableError(RuntimeError):
    """Redis is unreachable, so auth state cannot be checked."""


def _token_key(token: str) -> str:
    # Store a digest, never the token itself.
    return BLACKLIST_PREFIX + hashlib.sha256(token.encode("utf-8")).hexdigest()


async def blacklist_token(token: str, expires_at: int) -> None:
    """Blacklist `token` until its own expiry (`exp`, epoch seconds)."""
    ttl = int(expires_at - time.time())
    if ttl <= 0:
        return  # already expired, nothing to revoke
    try:
        await get_redis().set(_token_key(token), "1", ex=ttl)
    except RedisError as exc:
        raise AuthStateUnavailableError("Token blacklist is unavailable.") from exc


async def is_token_blacklisted(token: str) -> bool:
    try:
        return bool(await get_redis().exists(_token_key(token)))
    except RedisError as exc:
        raise AuthStateUnavailableError("Token blacklist is unavailable.") from exc
