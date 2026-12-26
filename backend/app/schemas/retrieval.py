import uuid
from datetime import date
from typing import Any, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from backend.app.core.config import settings

# Hard ceiling for the schema; RETRIEVAL_MAX_TOP_K can only lower it.
_TOP_K_CEILING = 50


class RetrievalFilters(BaseModel):
    """FR-025 / AL-227: narrow the search. All given filters must match."""

    model_config = ConfigDict(extra="forbid")  # a misspelt filter must not be ignored

    document_ids: Optional[list[uuid.UUID]] = Field(default=None, min_length=1, max_length=100)
    collection_id: Optional[uuid.UUID] = None
    uploaded_from: Optional[date] = None  # inclusive, UTC
    uploaded_to: Optional[date] = None  # inclusive, UTC
    file_types: Optional[list[Literal["pdf", "docx", "txt"]]] = Field(default=None, min_length=1, max_length=3)

    @model_validator(mode="after")
    def _dates_in_order(self) -> "RetrievalFilters":
        if self.uploaded_from and self.uploaded_to and self.uploaded_from > self.uploaded_to:
            raise ValueError("uploaded_from must not be after uploaded_to.")
        return self

    def is_empty(self) -> bool:
        return all(value is None for value in self.model_dump().values())


class RetrievalQuery(BaseModel):
    query: str = Field(..., min_length=1, max_length=4000)
    # FR-022 / AL-216: number of results. `n_results` is the older name and still accepted.
    top_k: Optional[int] = Field(default=None, ge=1, le=_TOP_K_CEILING)
    n_results: Optional[int] = Field(default=None, ge=1, le=_TOP_K_CEILING)
    include_public: bool = True
    include_private: bool = True
    # FR-024 / AL-224: "semantic" keeps the previous behaviour.
    mode: Literal["semantic", "keyword", "hybrid"] = "semantic"
    filters: Optional[RetrievalFilters] = None
    # FR-027 / AL-233: overrides the configured thresholds for this request; 0 turns them off.
    min_relevance: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    # FR-026 / AL-230: re-order the results with the cross-encoder (slower, more accurate).
    rerank: bool = False

    @field_validator("query")
    @classmethod
    def _query_not_blank(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("Query must not be empty or whitespace only.")
        return stripped

    @model_validator(mode="after")
    def _resolve_top_k(self) -> "RetrievalQuery":
        if self.top_k is not None and self.n_results is not None and self.top_k != self.n_results:
            raise ValueError("Give either top_k or n_results, not two different values.")
        if self.top_k is None and self.n_results is None:
            from backend.app.services.system_settings import get_search_settings

            requested = get_search_settings().default_top_k
        else:
            requested = self.top_k or self.n_results
        limit = min(settings.RETRIEVAL_MAX_TOP_K, _TOP_K_CEILING)
        if requested > limit:
            raise ValueError(f"top_k must be at most {limit}.")
        self.top_k = requested
        self.n_results = requested
        return self


class RetrievedChunkResponse(BaseModel):
    chroma_id: str
    document: str
    # Cosine distance; null when only keyword search found the chunk.
    distance: Optional[float] = None
    # Results are sorted by score, best first. Its scale depends on the mode: semantic =
    # cosine similarity in [0, 1]; keyword = BM25 (unbounded); hybrid = rank fusion. When
    # the response says reranked=true, score is the re-ranker's score (0 to 1).
    score: float
    # FR-027 / AL-233: normalised to 0-1 in every mode; what the threshold is applied to.
    relevance: float
    rank: int
    # FR-024: position of the chunk in each underlying search, and the BM25 terms it matched.
    semantic_rank: Optional[int] = None
    keyword_rank: Optional[int] = None
    # FR-026: the re-ranker's score, when re-ranking ran.
    rerank_score: Optional[float] = None
    matched_terms: list[str] = Field(default_factory=list)
    visibility: Literal["private", "public"]
    metadata: dict[str, Any]
    # FR-022 / AL-217: where the chunk came from, without digging through metadata.
    document_id: Optional[str] = None
    filename: Optional[str] = None
    section: Optional[str] = None
    chunk_index: Optional[int] = None
    # FR-061 / AL-246: where the text came from, so the UI can show "source: image on page X".
    source_type: Literal["text", "ocr"] = "text"
    page: Optional[int] = None
    bbox: Optional[list[float]] = None
    image_id: Optional[str] = None
    ocr_confidence: Optional[float] = None


class RetrievalResponse(BaseModel):
    query: str
    top_k: int
    mode: Literal["semantic", "keyword", "hybrid"] = "semantic"
    results: list[RetrievedChunkResponse]
    private_collection_hit: bool
    # FR-022 / AL-218: server-side search time (embedding + vector search + authorization).
    took_ms: float
    # FR-027 / AL-234: true when nothing relevant enough was found.
    no_relevant_results: bool = False
    # FR-026: whether results were re-ordered by the re-ranker.
    reranked: bool = False
    message: Optional[str] = None
