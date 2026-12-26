from fastapi import APIRouter

from backend.app.api.v1 import (
    admin,
    admin_chroma,
    admin_settings,
    auth,
    chat,
    collections,
    documents,
    keyword_search,
    live_search,
    public,
    retrieval,
    speech,
    users,
)

api_router = APIRouter()
api_router.include_router(auth.router)
api_router.include_router(users.router)
api_router.include_router(admin.router)
api_router.include_router(admin_chroma.router)
api_router.include_router(admin_settings.router)
api_router.include_router(documents.router)
api_router.include_router(retrieval.router)
api_router.include_router(keyword_search.router)
api_router.include_router(live_search.router)
api_router.include_router(chat.router)
api_router.include_router(speech.router)
api_router.include_router(public.router)
api_router.include_router(collections.router, prefix="/collections", tags=["collections"])
