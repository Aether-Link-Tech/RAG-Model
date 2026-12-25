"""Authentication routes: Firebase Google sign-in, JWT refresh rotation, and logout (FR-003)."""
import logging
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError

from backend.app.api.deps import CurrentUser, DbSession, bearer_scheme
from backend.app.core.config import settings
from backend.app.core.roles import UserRole
from backend.app.core.security import (
    TokenValidationError,
    create_access_token,
    create_refresh_token,
    decode_access_token,
    decode_refresh_token,
)
from backend.app.models.user import User
from backend.app.schemas.auth import (
    FirebaseAuthRequest,
    LogoutRequest,
    MessageResponse,
    RefreshRequest,
    TokenResponse,
)
from backend.app.services import audit_log
from backend.app.services.auth_state import (
    AuthStateUnavailableError,
    blacklist_token,
    is_token_blacklisted,
)
from backend.app.services.firebase_auth import (
    FirebaseAuthUnavailableError,
    FirebaseEmailNotVerifiedError,
    FirebaseTokenError,
    verify_firebase_id_token,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/auth", tags=["Authentication"])


def _client_ip(request: Request) -> str | None:
    return request.client.host if request.client else None


def _service_unavailable(exc: Exception) -> HTTPException:
    logger.error("Auth service unavailable: %s", exc)
    return HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail="Authentication service is temporarily unavailable.",
    )


def _unauthorized(detail: str) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=detail,
        headers={"WWW-Authenticate": "Bearer"},
    )


def _issue_tokens(user: User) -> TokenResponse:
    return TokenResponse(
        access_token=create_access_token(user.id, role=user.role),
        refresh_token=create_refresh_token(user.id),
        token_type="bearer",
        expires_in=settings.ACCESS_TOKEN_EXPIRE_MINUTES * 60,
        user=user,
    )


# --- Firebase Google authentication -> internal JWT session exchange -----------------


@router.post("/firebase", response_model=TokenResponse)
async def firebase_login(
    payload: FirebaseAuthRequest,
    request: Request,
    db: DbSession,
) -> TokenResponse:
    """Verify a Firebase ID Token and issue internal Aether-Link access + refresh JWTs."""
    client_ip = _client_ip(request)
    try:
        identity = await verify_firebase_id_token(payload.id_token)
    except FirebaseAuthUnavailableError as exc:
        raise _service_unavailable(exc) from exc
    except FirebaseEmailNotVerifiedError as exc:
        await audit_log.record_security_event(
            event_type=audit_log.AUTH_LOGIN_REJECTED,
            user_id=None,
            filename=None,
            reason="firebase_email_unverified",
            ip_address=client_ip,
        )
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=str(exc),
        ) from exc
    except FirebaseTokenError as exc:
        await audit_log.record_security_event(
            event_type=audit_log.AUTH_LOGIN_REJECTED,
            user_id=None,
            filename=None,
            reason="firebase_token_invalid",
            ip_address=client_ip,
        )
        raise _unauthorized(str(exc)) from exc

    # 1. Resolve existing Firebase identity by stable firebase_uid
    result = await db.execute(select(User).where(User.firebase_uid == identity.uid))
    user = result.scalar_one_or_none()

    if user is not None:
        if user.is_deleted:
            await audit_log.record_security_event(
                event_type=audit_log.AUTH_LOGIN_REJECTED,
                user_id=user.id,
                filename=None,
                reason="firebase_account_deleted",
                ip_address=client_ip,
            )
            raise _unauthorized("This account is no longer active.")

        try:
            user_status = getattr(user, "status", None)
        except Exception:
            user_status = None
        if user_status != "active":
            await audit_log.record_security_event(
                event_type=audit_log.AUTH_LOGIN_REJECTED,
                user_id=user.id,
                filename=None,
                reason="firebase_account_inactive_or_quarantined",
                ip_address=client_ip,
            )
            raise _unauthorized("This account is currently unavailable.")

        updated = False
        if not user.full_name and identity.full_name:
            user.full_name = identity.full_name
            updated = True
        if user.email != identity.email:
            email_conflict = (
                await db.execute(
                    select(User.id).where(
                        User.email == identity.email,
                        User.id != user.id,
                    )
                )
            ).scalar_one_or_none()
            if email_conflict is None:
                user.email = identity.email
                updated = True
            else:
                logger.warning(
                    "Skipping email sync for firebase user %s due to existing email conflict.",
                    user.id,
                )
        if not user.is_verified:
            user.is_verified = True
            updated = True
        if updated:
            user_id = user.id
            try:
                await db.commit()
                await db.refresh(user)
            except IntegrityError:
                await db.rollback()
                logger.warning(
                    "Email sync hit a concurrent unique constraint for firebase user %s; "
                    "preserving existing account email.",
                    user_id,
                )
                reloaded = (
                    await db.execute(select(User).where(User.firebase_uid == identity.uid))
                ).scalar_one_or_none()
                if (
                    reloaded is None
                    or reloaded.is_deleted
                    or getattr(reloaded, "status", None) != "active"
                ):
                    raise _unauthorized("This account is currently unavailable.")
                user = reloaded
    else:
        # 2. Check for existing account with the same email (do NOT auto-link legacy rows)
        existing_email_user = (
            await db.execute(select(User).where(User.email == identity.email))
        ).scalar_one_or_none()

        if existing_email_user is not None:
            if existing_email_user.is_deleted:
                await audit_log.record_security_event(
                    event_type=audit_log.AUTH_LOGIN_REJECTED,
                    user_id=existing_email_user.id,
                    filename=None,
                    reason="firebase_email_belongs_to_deleted_account",
                    ip_address=client_ip,
                )
                raise _unauthorized("This account is no longer active.")

            try:
                existing_status = getattr(existing_email_user, "status", None)
            except Exception:
                existing_status = None
            if existing_status != "active":
                await audit_log.record_security_event(
                    event_type=audit_log.AUTH_LOGIN_REJECTED,
                    user_id=existing_email_user.id,
                    filename=None,
                    reason="firebase_email_belongs_to_quarantined_account",
                    ip_address=client_ip,
                )
                raise _unauthorized("This account is currently unavailable.")

            if existing_email_user.firebase_uid is None:
                await audit_log.record_security_event(
                    event_type=audit_log.AUTH_LOGIN_REJECTED,
                    user_id=existing_email_user.id,
                    filename=None,
                    reason="firebase_legacy_email_conflict",
                    ip_address=client_ip,
                )
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail=(
                        "An existing account with this email is not linked to Google Sign-In. "
                        "Please contact an administrator."
                    ),
                )

            await audit_log.record_security_event(
                event_type=audit_log.AUTH_LOGIN_REJECTED,
                user_id=existing_email_user.id,
                filename=None,
                reason="firebase_uid_email_conflict",
                ip_address=client_ip,
            )
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="This email address is already associated with another account.",
            )

        # 3. Provision a new non-privileged Google user (never auto-assign admin)
        user = User(
            email=identity.email,
            firebase_uid=identity.uid,
            hashed_password=None,
            full_name=identity.full_name,
            role=UserRole.USER.value,
            is_verified=True,
            status="active",
        )
        db.add(user)
        try:
            await db.commit()
            await db.refresh(user)
        except IntegrityError as exc:
            await db.rollback()
            # Handle concurrent first-login race for the same firebase_uid
            raced = (
                await db.execute(select(User).where(User.firebase_uid == identity.uid))
            ).scalar_one_or_none()
            if (
                raced is not None
                and not raced.is_deleted
                and getattr(raced, "status", None) == "active"
            ):
                user = raced
            else:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="An account conflict occurred while signing in. Please try again.",
                ) from exc

    await audit_log.record_security_event(
        event_type=audit_log.AUTH_LOGIN_SUCCEEDED,
        user_id=user.id,
        filename=None,
        reason="firebase_google_login",
        ip_address=client_ip,
    )
    return _issue_tokens(user)


# --- Refresh token rotation & logout (FR-003) ----------------------------------------


@router.post("/refresh", response_model=TokenResponse)
async def refresh_tokens(payload: RefreshRequest, db: DbSession) -> TokenResponse:
    """Swap a refresh token for a new pair. The role is re-read from the database,
    so a role change takes effect here (FR-004). The old refresh token is revoked."""
    try:
        claims = decode_refresh_token(payload.refresh_token)
    except TokenValidationError as exc:
        raise _unauthorized("Invalid or expired refresh token.") from exc

    try:
        if await is_token_blacklisted(payload.refresh_token):
            raise _unauthorized("Refresh token has been revoked.")
    except AuthStateUnavailableError as exc:
        raise _service_unavailable(exc) from exc

    result = await db.execute(
        select(User).where(User.id == claims["user_id"], User.is_deleted.is_(False))
    )
    user = result.scalar_one_or_none()
    try:
        user_status = getattr(user, "status", None) if user is not None else None
    except Exception:
        user_status = None

    if user is None or not user.is_verified or user_status != "active":
        raise _unauthorized("Invalid or expired refresh token.")

    try:
        await blacklist_token(payload.refresh_token, claims["exp"])
    except AuthStateUnavailableError as exc:
        raise _service_unavailable(exc) from exc
    return _issue_tokens(user)


@router.post("/logout", response_model=MessageResponse)
async def logout(
    current_user: CurrentUser,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_scheme)],
    payload: LogoutRequest | None = None,
) -> MessageResponse:
    """Revoke the caller's access token (and refresh token, if sent) until they expire."""
    # get_current_user has already validated this token.
    access_token = credentials.credentials
    access_claims = decode_access_token(access_token)

    refresh_exp: int | None = None
    if payload is not None and payload.refresh_token:
        try:
            refresh_claims = decode_refresh_token(payload.refresh_token)
        except TokenValidationError:
            refresh_claims = None
        # Only revoke a refresh token that belongs to the caller.
        if refresh_claims is not None and refresh_claims["user_id"] == current_user.id:
            refresh_exp = refresh_claims["exp"]

    try:
        await blacklist_token(access_token, access_claims["exp"])
        if refresh_exp is not None:
            await blacklist_token(payload.refresh_token, refresh_exp)
    except AuthStateUnavailableError as exc:
        raise _service_unavailable(exc) from exc
    return MessageResponse(message="Logged out.")
