"""Admin-only System Settings routes.

Mounted under `/api/v1/admin/settings` with a router-level ADMIN role guard.
"""
from __future__ import annotations

import asyncio

from fastapi import APIRouter, Depends, HTTPException, Request, status

from backend.app.api.deps import AdminUser, require_roles
from backend.app.core.roles import UserRole
from backend.app.schemas.system_settings import (
    SearchSettingsResponse,
    SearchSettingsUpdate,
)
from backend.app.services import audit_log, system_settings

router = APIRouter(
    prefix="/admin/settings",
    tags=["Admin Settings"],
    dependencies=[Depends(require_roles(UserRole.ADMIN))],
)


@router.get("/search", response_model=SearchSettingsResponse)
async def get_search_settings(_admin: AdminUser) -> SearchSettingsResponse:
    """Return active search strategy and retrieval thresholds."""
    return await asyncio.to_thread(system_settings.get_search_settings)


@router.put("/search", response_model=SearchSettingsResponse)
async def update_search_settings(
    payload: SearchSettingsUpdate,
    admin: AdminUser,
    request: Request,
) -> SearchSettingsResponse:
    """Update active search strategy and thresholds, persisting them atomically."""
    actor = getattr(admin, "email", None) or str(admin.id)
    try:
        updated = await asyncio.to_thread(
            system_settings.update_search_settings,
            payload,
            updated_by=actor,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=str(exc),
        ) from exc

    await audit_log.record_security_event(
        event_type=audit_log.SYSTEM_SETTINGS_UPDATED,
        user_id=admin.id,
        filename=None,
        reason=(
            f"Admin updated search settings: mode={updated.search_mode}, "
            f"min_similarity={updated.min_similarity}, "
            f"min_keyword_relevance={updated.min_keyword_relevance}, "
            f"default_top_k={updated.default_top_k}"
        ),
        ip_address=request.client.host if request.client else None,
    )
    return updated


@router.post("/search/reset", response_model=SearchSettingsResponse)
async def reset_search_settings(
    admin: AdminUser,
    request: Request,
) -> SearchSettingsResponse:
    """Reset search settings back to environment defaults."""
    restored = await asyncio.to_thread(system_settings.reset_search_settings)
    await audit_log.record_security_event(
        event_type=audit_log.SYSTEM_SETTINGS_RESET,
        user_id=admin.id,
        filename=None,
        reason="Admin reset search settings to environment defaults",
        ip_address=request.client.host if request.client else None,
    )
    return restored
