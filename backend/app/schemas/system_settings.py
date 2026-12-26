"""Pydantic schemas for admin-configurable System Settings (search strategy)."""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

SearchMode = Literal["hybrid", "semantic", "keyword"]


class SearchSettingsResponse(BaseModel):
    search_mode: SearchMode
    min_similarity: float = Field(..., ge=0.0, le=1.0)
    min_keyword_relevance: float = Field(..., ge=0.0, le=1.0)
    default_top_k: int = Field(..., ge=1, le=50)
    max_top_k: int
    embedding_model: str
    embedding_model_version: str
    distance_metric: str = "cosine"
    updated_at: str | None = None
    updated_by: str | None = None
    is_default: bool = True


class SearchSettingsUpdate(BaseModel):
    search_mode: SearchMode
    min_similarity: float | None = Field(default=None, ge=0.0, le=1.0)
    min_keyword_relevance: float | None = Field(default=None, ge=0.0, le=1.0)
    default_top_k: int | None = Field(default=None, ge=1, le=50)
