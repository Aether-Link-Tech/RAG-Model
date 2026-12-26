// Mirrors UserResponse in backend/app/schemas/user.py
export interface User {
  id: string;
  email: string;
  full_name?: string | null;
  avatar_url?: string | null;
  role: 'admin' | 'user' | string;
  is_verified?: boolean; // FR-001: false until the email link is used
  created_at: string;
  is_deleted: boolean;
}

// Mirrors TokenResponse in backend/app/schemas/auth.py
export interface TokenResponse {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
  user: User;
}

// Mirrors CollectionResponse in backend/app/api/v1/collections.py
export interface Collection {
  id: string;
  name: string;
  document_count: number;
}

// Mirrors AuditLogEntry / AuditLogPage in backend/app/api/v1/admin.py
export type AuditEventType =
  | 'upload_rejected'
  | 'replace_rejected'
  | 'access_denied'
  | 'download_blocked'
  | 'document_published'
  | 'ocr_image_skipped';

export interface AuditLogEntry {
  id: string;
  user_id: string | null;
  event_type: AuditEventType;
  filename: string | null;
  reason: string;
  ip_address: string | null;
  created_at: string;
}

export interface AuditLogPage {
  items: AuditLogEntry[];
  total: number;
  limit: number;
  offset: number;
}

// FR-076 admin per-user health (GET /api/v1/admin/users/health, AL-272).
// Metrics are null when the health endpoint isn't deployed and the page falls back to /admin/users.
export type AccountStatus = 'active' | 'quarantined';

export interface UserHealth {
  id: string;
  email: string;
  full_name: string | null;
  role: string;
  status: AccountStatus | null;
  quarantined: boolean;
  document_count: number | null;
  storage_bytes: number | null;
  // FR-085 / AL-351: limit that applies to the user (0 = none) and whether it is the default.
  storage_limit_bytes: number | null;
  storage_limit_is_default: boolean | null;
  last_activity: string | null;
}

export interface UserHealthReport {
  users: UserHealth[];
  metricsAvailable: boolean;
}

// AL-274 admin actions on one user (FR-073 wipe, FR-074 un-quarantine).
export type AdminUserAction = 'wipe' | 'unquarantine' | 'storage-limit';

// Result of POST /api/v1/admin/users/{id}/wipe (mirrors UserWipeResponse in backend/app/schemas/user.py).
export interface WipeSummary {
  target_user_id: string;
  documents_deleted: number;
  collections_deleted: number;
  conversations_deleted: number;
  public_files_deleted: number;
  public_vectors_deleted: number;
  private_collection_deleted: boolean;
  private_storage_deleted: boolean;
  already_clean: boolean;
  is_retry: boolean;
}

// ---------- Admin ChromaDB dashboard (/api/v1/admin/chromadb) ----------
export type ChromaConnectionStatus = 'connected' | 'unhealthy' | 'not_reachable';
export type ChromaCollectionKind = 'public' | 'private' | 'unknown';

export interface ChromaStatus {
  status: ChromaConnectionStatus;
  host: string;
  port: number;
  latency_ms: number | null;
  heartbeat: string | number | null;
  version: string | null;
  public_collection: string;
  private_collection_template: string;
  embedding_model: string;
  embedding_model_version: string;
  embedding_dim: number;
  embedding_batch_size: number;
  collection_count: number;
  total_vectors: number;
  public_vectors: number;
  private_vectors: number;
  unknown_collections: number;
  error: string | null;
  checked_at: string;
}

export interface ChromaCollectionSummary {
  name: string;
  kind: ChromaCollectionKind;
  owner_user_id: string | null;
  owner_email?: string | null;
  owner_name?: string | null;
  vector_count: number;
  metadata: Record<string, unknown>;
  is_expected: boolean;
}

export interface ChromaCollectionsResponse {
  items: ChromaCollectionSummary[];
  total: number;
}

export interface ChromaSampleChunk {
  chunk_id: string;
  document_id: string | null;
  filename: string | null;
  chunk_index: number | null;
  visibility: string | null;
  user_id: string | null;
  owner_email?: string | null;
  owner_name?: string | null;
  created_at?: string | null;
  preview: string | null;
  content?: string | null;
  metadata?: Record<string, unknown>;
}

export interface ChromaCollectionDetail extends ChromaCollectionSummary {
  text_redacted: boolean;
  sample_chunks: ChromaSampleChunk[];
}

export type ChromaExportFormat = 'original' | 'csv' | 'json' | 'jsonl' | 'markdown' | 'xml';

export interface ChromaExportResult {
  blob: Blob;
  filename: string;
  format: ChromaExportFormat;
  documentCount: number;
  chunkCount: number;
  skippedCount: number;
}

export interface ChromaDocumentItem {
  document_id: string;
  filename: string | null;
  collection_name: string;
  kind: ChromaCollectionKind;
  owner_user_id: string | null;
  owner_email: string | null;
  owner_name: string | null;
  owner_role: string | null;
  chunk_count: number;
  created_at: string | null;
  metadata: Record<string, unknown>;
  original_available?: boolean;
  original_unavailable_reason?: string | null;
}

export interface ChromaDocumentsResponse {
  items: ChromaDocumentItem[];
  total: number;
  public_total: number;
  private_total: number;
}

export interface ChromaDocumentDetail extends ChromaDocumentItem {
  chunks: ChromaSampleChunk[];
}

export interface ChromaDocumentTarget {
  collection_name: string;
  document_id: string;
  chunk_ids?: string[];
}

export interface ChromaActionResponse {
  action: string;
  target: string;
  success: boolean;
  message: string;
  details: Record<string, unknown>;
}

export interface ChromaIntegrityReport {
  available: boolean;
  generated_at: string | null;
  source: string | null;
  issues_count: number;
  critical_count: number;
  summary: Record<string, unknown> | null;
  issues: Array<Record<string, unknown>>;
}

// ---------- Retrieval query (/api/v1/retrieval/query) ----------
export type RetrievalSearchMode = 'hybrid' | 'semantic' | 'keyword';

export interface RetrievalQueryRequest {
  query: string;
  top_k?: number;
  include_public?: boolean;
  include_private?: boolean;
  mode?: RetrievalSearchMode;
  min_relevance?: number;
}

export interface RetrievedChunkHit {
  chroma_id: string;
  document: string;
  distance: number | null;
  score: number;
  relevance: number;
  rank: number;
  semantic_rank: number | null;
  keyword_rank: number | null;
  rerank_score: number | null;
  matched_terms: string[];
  visibility: 'private' | 'public';
  metadata: Record<string, unknown>;
  document_id: string | null;
  filename: string | null;
  section: string | null;
  chunk_index: number | null;
  source_type: 'text' | 'ocr';
  page: number | null;
}

export interface RetrievalQueryResponse {
  query: string;
  top_k: number;
  mode: RetrievalSearchMode;
  results: RetrievedChunkHit[];
  private_collection_hit: boolean;
  took_ms: number;
  no_relevant_results: boolean;
  reranked: boolean;
  message: string | null;
}

// ---------- Admin System Settings (/api/v1/admin/settings) ----------
export interface SearchSettings {
  search_mode: RetrievalSearchMode;
  min_similarity: number;
  min_keyword_relevance: number;
  default_top_k: number;
  max_top_k: number;
  embedding_model: string;
  embedding_model_version: string;
  distance_metric: string;
  updated_at: string | null;
  updated_by: string | null;
  is_default: boolean;
}

export interface SearchSettingsUpdate {
  search_mode: RetrievalSearchMode;
  min_similarity?: number;
  min_keyword_relevance?: number;
  default_top_k?: number;
}

export * from './document';
export * from './chat';
export * from './search';
export * from './ocr';
