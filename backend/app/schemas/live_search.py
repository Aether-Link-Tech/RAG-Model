"""Live search: results while the user types (FR-097 / AL-407)."""
from typing import Literal, Optional

from pydantic import BaseModel, Field, field_validator


class LiveSearchQuery(BaseModel):
    query: str = Field(..., min_length=1, max_length=200)
    limit: int = Field(default=8, ge=1, le=10)  # documents, not passages
    include_public: bool = True
    include_private: bool = True

    @field_validator("query")
    @classmethod
    def _query_not_blank(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("Query must not be empty or whitespace only.")
        return stripped


class LiveSearchHit(BaseModel):
    """The best passage of one document."""

    document_id: str
    filename: Optional[str] = None
    visibility: Literal["private", "public"]
    is_owner: bool  # only the owner can open the file itself (viewer, download)
    page: Optional[int] = None
    section: Optional[str] = None
    chunk_index: Optional[int] = None
    source_type: Literal["text", "ocr"] = "text"
    snippet: str  # a short window of the passage around the first matched word
    text: str  # the whole passage, for the preview
    matched_terms: list[str] = Field(default_factory=list)
    relevance: float  # 0 to 1


class LiveSearchResponse(BaseModel):
    query: str
    # "keyword" for short queries, or when meaning-based search is unavailable.
    mode: Literal["keyword", "hybrid", "semantic"]
    took_ms: float
    results: list[LiveSearchHit]
    message: Optional[str] = None
