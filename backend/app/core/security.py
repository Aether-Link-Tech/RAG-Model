from datetime import datetime, timedelta, timezone
from typing import Any
import uuid

import jwt
from jwt import PyJWTError

from backend.app.core.config import settings
from backend.app.core.roles import UserRole

# Token types carried in the `typ` claim. Access tokens minted before this
# claim existed have no `typ` and are still treated as access tokens.
ACCESS_TOKEN_TYPE = "access"
REFRESH_TOKEN_TYPE = "refresh"


class TokenValidationError(ValueError):
    """Raised when a JWT access token is missing required claims, expired, or invalid."""


def _encode(
    payload: dict[str, Any],
    *,
    secret_key: str | None = None,
    algorithm: str | None = None,
) -> str:
    return jwt.encode(
        payload,
        secret_key if secret_key is not None else settings.SECRET_KEY,
        algorithm=algorithm if algorithm is not None else settings.ALGORITHM,
    )


def _base_claims(subject: uuid.UUID | str, token_type: str, lifetime: timedelta) -> dict[str, Any]:
    now = datetime.now(timezone.utc)
    return {
        "sub": str(subject),
        "typ": token_type,
        # Unique per token, so two tokens minted in the same second never collide
        # in the logout blacklist.
        "jti": uuid.uuid4().hex,
        "iat": int(now.timestamp()),
        "exp": int((now + lifetime).timestamp()),
        "iss": settings.JWT_ISSUER,
        "aud": settings.JWT_AUDIENCE,
    }


def create_access_token(
    subject: uuid.UUID | str,
    *,
    role: UserRole | str = UserRole.USER,
    expires_delta: timedelta | None = None,
    issuer: str | None = None,
    audience: str | None = None,
    secret_key: str | None = None,
    algorithm: str | None = None,
) -> str:
    """Create a signed JWT access token bound to the caller's UUID (`sub`) and role (`role`).

    Raises ValueError if `role` is not a valid `UserRole`.
    """
    role_claim = UserRole(role).value
    delta = (
        expires_delta
        if expires_delta is not None
        else timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES)
    )
    payload = _base_claims(subject, ACCESS_TOKEN_TYPE, delta)
    payload["role"] = role_claim
    if issuer is not None:
        payload["iss"] = issuer
    if audience is not None:
        payload["aud"] = audience
    return _encode(payload, secret_key=secret_key, algorithm=algorithm)


def create_refresh_token(subject: uuid.UUID | str, *, expires_delta: timedelta | None = None) -> str:
    """Refresh tokens carry no role: `/auth/refresh` re-reads the role from the database."""
    delta = (
        expires_delta
        if expires_delta is not None
        else timedelta(days=settings.REFRESH_TOKEN_EXPIRE_DAYS)
    )
    return _encode(_base_claims(subject, REFRESH_TOKEN_TYPE, delta))


def _decode(token: str, required: list[str]) -> dict[str, Any]:
    if not token or not isinstance(token, str):
        raise TokenValidationError("Missing authentication token.")
    try:
        payload = jwt.decode(
            token,
            settings.SECRET_KEY,
            algorithms=[settings.ALGORITHM],
            issuer=settings.JWT_ISSUER,
            audience=settings.JWT_AUDIENCE,
            options={"require": required},
        )
    except PyJWTError as exc:
        raise TokenValidationError("Invalid or expired authentication token.") from exc

    raw_sub = payload.get("sub")
    if not raw_sub or not isinstance(raw_sub, str):
        raise TokenValidationError("Token subject claim is missing.")
    try:
        payload["user_id"] = uuid.UUID(raw_sub)
    except (ValueError, TypeError) as exc:
        raise TokenValidationError("Token subject claim is not a valid UUID.") from exc
    return payload


def decode_access_token(token: str) -> dict[str, Any]:
    """Validate JWT signature, expiration, issuer, audience, UUID subject, and role claim.

    On success `payload["user_id"]` is a UUID and `payload["role"]` is a `UserRole`.
    Refresh tokens are rejected.
    """
    payload = _decode(token, ["sub", "role", "exp", "iat", "iss", "aud"])
    if payload.get("typ", ACCESS_TOKEN_TYPE) != ACCESS_TOKEN_TYPE:
        raise TokenValidationError("Token is not an access token.")

    raw_role = payload.get("role")
    try:
        payload["role"] = UserRole(raw_role)
    except ValueError as exc:
        raise TokenValidationError("Token role claim is invalid.") from exc

    return payload


def decode_refresh_token(token: str) -> dict[str, Any]:
    payload = _decode(token, ["sub", "typ", "jti", "exp", "iat", "iss", "aud"])
    if payload.get("typ") != REFRESH_TOKEN_TYPE:
        raise TokenValidationError("Token is not a refresh token.")
    return payload
