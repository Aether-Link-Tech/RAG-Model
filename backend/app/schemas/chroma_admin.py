"""Pydantic v2 schemas for admin ChromaDB management endpoints."""
from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field

ChromaHealthStatus = Literal["connected", "unhealthy", "not_reachable"]
ChromaCollectionKind = Literal["public", "private", "unknown"]
ChromaExportFormat = Literal["original", "csv", "json", "jsonl", "markdown", "xml"]


class ChromaStatusResponse(BaseModel):
    status: ChromaHealthStatus
    host: str
    port: int
    latency_ms: float | None = None
    heartbeat: str | int | None = None
    version: str | None = None
    public_collection: str
    private_collection_template: str
    embedding_model: str
    embedding_model_version: str
    embedding_dim: int
    embedding_batch_size: int
    collection_count: int = 0
    total_vectors: int = 0
    public_vectors: int = 0
    private_vectors: int = 0
    unknown_collections: int = 0
    error: str | None = None
    checked_at: str


class ChromaCollectionSummary(BaseModel):
    name: str
    kind: ChromaCollectionKind
    owner_user_id: str | None = None
    owner_email: str | None = None
    owner_name: str | None = None
    vector_count: int = 0
    metadata: dict[str, Any] = Field(default_factory=dict)
    is_expected: bool


class ChromaCollectionsResponse(BaseModel):
    items: list[ChromaCollectionSummary]
    total: int


class ChromaSampleChunkMeta(BaseModel):
    chunk_id: str
    document_id: str | None = None
    filename: str | None = None
    chunk_index: int | None = None
    visibility: str | None = None
    user_id: str | None = None
    owner_email: str | None = None
    owner_name: str | None = None
    created_at: str | None = None
    preview: str | None = None
    content: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class ChromaCollectionDetailResponse(BaseModel):
    name: str
    kind: ChromaCollectionKind
    owner_user_id: str | None = None
    owner_email: str | None = None
    owner_name: str | None = None
    vector_count: int = 0
    metadata: dict[str, Any] = Field(default_factory=dict)
    is_expected: bool
    text_redacted: bool = False
    sample_chunks: list[ChromaSampleChunkMeta] = Field(default_factory=list)


class ChromaDocumentItem(BaseModel):
    document_id: str
    filename: str | None = None
    collection_name: str
    kind: ChromaCollectionKind
    owner_user_id: str | None = None
    owner_email: str | None = None
    owner_name: str | None = None
    owner_role: str | None = None
    chunk_count: int = 0
    created_at: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)
    original_available: bool = False
    original_unavailable_reason: str | None = None


class ChromaDocumentsResponse(BaseModel):
    items: list[ChromaDocumentItem]
    total: int
    public_total: int = 0
    private_total: int = 0


class ChromaDocumentDetailResponse(BaseModel):
    document_id: str
    filename: str | None = None
    collection_name: str
    kind: ChromaCollectionKind
    owner_user_id: str | None = None
    owner_email: str | None = None
    owner_name: str | None = None
    owner_role: str | None = None
    chunk_count: int = 0
    created_at: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)
    original_available: bool = False
    original_unavailable_reason: str | None = None
    chunks: list[ChromaSampleChunkMeta] = Field(default_factory=list)


class ChromaDocumentTarget(BaseModel):
    collection_name: str = Field(..., min_length=1, max_length=256)
    document_id: str = Field(..., min_length=1, max_length=256)
    chunk_ids: list[str] | None = Field(default=None, min_length=1, max_length=2000)


class ChromaBulkDeleteRequest(BaseModel):
    targets: list[ChromaDocumentTarget] = Field(..., min_length=1, max_length=500)
    confirm: Literal[True]


class ChromaBulkDownloadRequest(BaseModel):
    targets: list[ChromaDocumentTarget] = Field(..., min_length=1, max_length=500)
    format: ChromaExportFormat = "json"


class ChromaActionResponse(BaseModel):
    action: str
    target: str
    success: bool
    message: str
    details: dict[str, Any] = Field(default_factory=dict)


class ChromaIntegrityReportResponse(BaseModel):
    available: bool
    generated_at: str | None = None
    source: str | None = None
    issues_count: int = 0
    critical_count: int = 0
    summary: dict[str, Any] | None = None
    issues: list[dict[str, Any]] = Field(default_factory=list)
