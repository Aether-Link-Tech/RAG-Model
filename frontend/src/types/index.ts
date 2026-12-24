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

export * from './document';
export * from './chat';
export * from './search';
