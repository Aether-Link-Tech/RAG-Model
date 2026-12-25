"""Firebase Admin SDK token verification service (Phase 2).

Initializes a singleton Firebase Admin app using backend environment settings
and verifies Firebase ID Tokens (signature, issuer, audience/project, expiration,
revocation status, and verified email). Never logs raw tokens or private keys.
"""
from __future__ import annotations

import asyncio
from dataclasses import dataclass
import logging
import threading

import firebase_admin
from firebase_admin import auth as firebase_auth
from firebase_admin import credentials as firebase_credentials
from firebase_admin import exceptions as firebase_exceptions

from backend.app.core.config import settings
from backend.app.schemas.auth import normalize_email

logger = logging.getLogger(__name__)

_FIREBASE_APP_NAME = "aether-link-firebase-auth"
_app_lock = threading.Lock()
_firebase_app: firebase_admin.App | None = None


class FirebaseAuthUnavailableError(RuntimeError):
    """Raised when Firebase Admin is not configured or temporarily unreachable."""


class FirebaseTokenError(ValueError):
    """Raised when a Firebase ID Token is invalid, expired, revoked, or malformed."""


class FirebaseEmailNotVerifiedError(FirebaseTokenError):
    """Raised when the verified Firebase token does not have a verified email."""


@dataclass(frozen=True)
class FirebaseIdentity:
    """Verified identity extracted exclusively from a Firebase ID Token."""

    uid: str
    email: str
    full_name: str | None
    email_verified: bool


def _get_firebase_app() -> firebase_admin.App:
    """Return the process-wide singleton Firebase Admin app, initializing it once."""
    global _firebase_app
    if _firebase_app is not None:
        return _firebase_app

    with _app_lock:
        if _firebase_app is not None:
            return _firebase_app

        if not settings.firebase_admin_configured:
            raise FirebaseAuthUnavailableError(
                "Firebase authentication is not configured on this server."
            )

        try:
            _firebase_app = firebase_admin.get_app(_FIREBASE_APP_NAME)
            return _firebase_app
        except ValueError:
            pass

        project_id = settings.FIREBASE_PROJECT_ID.strip()
        try:
            cred = firebase_credentials.Certificate(
                {
                    "type": "service_account",
                    "project_id": project_id,
                    "client_email": settings.FIREBASE_CLIENT_EMAIL.strip(),
                    "private_key": settings.firebase_private_key_pem,
                    "token_uri": "https://oauth2.googleapis.com/token",
                }
            )
            _firebase_app = firebase_admin.initialize_app(
                cred,
                options={"projectId": project_id},
                name=_FIREBASE_APP_NAME,
            )
        except Exception as exc:
            logger.error("Failed to initialize Firebase Admin SDK: %s", type(exc).__name__)
            raise FirebaseAuthUnavailableError(
                "Firebase authentication service could not be initialized."
            ) from exc

        return _firebase_app


def reset_firebase_app_cache() -> None:
    """Test helper to clear the cached singleton Firebase app reference."""
    global _firebase_app
    with _app_lock:
        _firebase_app = None


def _verify_sync(id_token: str) -> FirebaseIdentity:
    token = (id_token or "").strip()
    if not token:
        raise FirebaseTokenError("Authentication token is required.")

    app = _get_firebase_app()
    expected_project_id = (app.project_id or settings.FIREBASE_PROJECT_ID).strip()
    expected_issuer = f"https://securetoken.google.com/{expected_project_id}"

    try:
        decoded = firebase_auth.verify_id_token(
            token, app=app, check_revoked=True, clock_skew_seconds=60
        )
    except (
        firebase_auth.InvalidIdTokenError,
        firebase_auth.ExpiredIdTokenError,
        firebase_auth.RevokedIdTokenError,
        firebase_auth.UserDisabledError,
        ValueError,
    ) as exc:
        logger.warning("Rejected Firebase ID token: %s (%s)", type(exc).__name__, exc)
        raise FirebaseTokenError("Invalid or expired authentication token.") from exc
    except (firebase_auth.CertificateFetchError, firebase_exceptions.FirebaseError) as exc:
        logger.error("Firebase verification service error: %s", type(exc).__name__)
        raise FirebaseAuthUnavailableError(
            "Firebase authentication service is temporarily unavailable."
        ) from exc

    if not isinstance(decoded, dict):
        raise FirebaseTokenError("Invalid authentication token payload.")

    # Defense-in-depth checks on project audience, issuer, and Google provider
    if decoded.get("aud") != expected_project_id or decoded.get("iss") != expected_issuer:
        logger.warning("Rejected Firebase ID token with unexpected audience or issuer.")
        raise FirebaseTokenError("Invalid authentication token audience or issuer.")

    firebase_claims = decoded.get("firebase")
    sign_in_provider = (
        firebase_claims.get("sign_in_provider")
        if isinstance(firebase_claims, dict)
        else None
    )
    if sign_in_provider != "google.com":
        logger.warning("Rejected Firebase ID token with unsupported sign-in provider.")
        raise FirebaseTokenError("Only Google sign-in is supported.")

    uid = str(decoded.get("uid") or decoded.get("sub") or "").strip()
    if not uid or len(uid) > 255:
        raise FirebaseTokenError("Authentication token is missing a valid user identifier.")

    raw_email = decoded.get("email")
    if not isinstance(raw_email, str) or not raw_email.strip():
        raise FirebaseTokenError("Authentication token is missing an email address.")

    if decoded.get("email_verified") is not True:
        raise FirebaseEmailNotVerifiedError(
            "A verified Google email address is required to sign in."
        )

    try:
        normalized_email = normalize_email(raw_email)
    except ValueError as exc:
        raise FirebaseTokenError("Authentication token contains an invalid email address.") from exc

    raw_name = decoded.get("name")
    full_name: str | None = None
    if isinstance(raw_name, str):
        cleaned = raw_name.strip()
        if cleaned:
            full_name = cleaned[:255]

    return FirebaseIdentity(
        uid=uid,
        email=normalized_email,
        full_name=full_name,
        email_verified=True,
    )


async def verify_firebase_id_token(id_token: str) -> FirebaseIdentity:
    """Verify a Firebase ID Token off the event loop and return its verified identity."""
    return await asyncio.to_thread(_verify_sync, id_token)
