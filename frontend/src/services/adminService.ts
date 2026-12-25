// FR-069 admin audit log viewer: GET /api/v1/admin/audit-log (admins only)
import api, { hasStatus } from './api';
import type {
  AuditEventType,
  AuditLogPage,
  ChromaActionResponse,
  ChromaCollectionDetail,
  ChromaCollectionKind,
  ChromaCollectionsResponse,
  ChromaDocumentDetail,
  ChromaDocumentsResponse,
  ChromaDocumentTarget,
  ChromaIntegrityReport,
  ChromaStatus,
  User,
  UserHealth,
  UserHealthReport,
  WipeSummary,
} from '../types';

export interface AuditQuery {
  eventType?: AuditEventType | '';
  q?: string;
  since?: string; // yyyy-mm-dd
  until?: string;
  limit?: number;
  offset?: number;
}

export async function fetchAuditLog({ eventType, q, since, until, limit = 25, offset = 0 }: AuditQuery): Promise<AuditLogPage> {
  const params: Record<string, string | number> = { limit, offset };
  if (eventType) params.event_type = eventType;
  if (q?.trim()) params.q = q.trim();
  if (since) params.since = new Date(`${since}T00:00:00`).toISOString();
  if (until) params.until = new Date(`${until}T23:59:59`).toISOString();
  const { data } = await api.get<AuditLogPage>('/admin/audit-log', { params });
  return data;
}

// Landing page: admins choose which public documents guests can ask about.
export async function setShowcase(documentId: string, showcase: boolean): Promise<{ id: string; showcase: boolean }> {
  const { data } = await api.patch<{ id: string; filename: string; showcase: boolean }>(
    `/admin/documents/${documentId}/showcase`,
    { showcase },
  );
  return data;
}

// ---------- FR-076 per-user health dashboard (AL-273) ----------

const HEALTH_PAGE_SIZE = 200;
const HEALTH_MAX_PAGES = 50; // safety stop: 10,000 accounts

type RawHealth = Record<string, unknown>;
type RawHealthPage = { items?: RawHealth[]; total?: number } | RawHealth[];

const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const str = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);

// Maps one row of GET /admin/users/health (AL-272) onto UserHealth.
// Accepts the alternative field names discussed for the endpoint so the page keeps working if they change.
export function toUserHealth(raw: RawHealth): UserHealth {
  const status = str(raw.status);
  const quarantined = raw.quarantined ?? raw.is_quarantined;
  return {
    id: String(raw.id),
    email: String(raw.email ?? ''),
    full_name: str(raw.full_name),
    role: str(raw.role) ?? 'user',
    status: status === 'quarantined' || status === 'active' ? status : null,
    quarantined: typeof quarantined === 'boolean' ? quarantined : status === 'quarantined',
    document_count: num(raw.document_count ?? raw.documents),
    storage_bytes: num(raw.storage_bytes ?? raw.storage_used_bytes ?? raw.storage_used),
    storage_limit_bytes: num(raw.storage_limit_bytes),
    storage_limit_is_default: typeof raw.storage_limit_is_default === 'boolean' ? raw.storage_limit_is_default : null,
    last_activity: str(raw.last_activity ?? raw.last_activity_at),
  };
}

// Accounts only, used until the health endpoint is deployed: no metrics or quarantine data.
function fromAccount(user: User): UserHealth {
  return {
    id: user.id,
    email: user.email,
    full_name: user.full_name ?? null,
    role: user.role,
    status: null,
    quarantined: false,
    document_count: null,
    storage_bytes: null,
    storage_limit_bytes: null,
    storage_limit_is_default: null,
    last_activity: null,
  };
}

/** Loads every user's health row (all pages); filtering and sorting happen in the page. */
export async function fetchUserHealth(): Promise<UserHealthReport> {
  try {
    const users: UserHealth[] = [];
    for (let page = 0; page < HEALTH_MAX_PAGES; page++) {
      const { data } = await api.get<RawHealthPage>('/admin/users/health', {
        params: { limit: HEALTH_PAGE_SIZE, offset: page * HEALTH_PAGE_SIZE },
      });
      const items = Array.isArray(data) ? data : (data.items ?? []);
      users.push(...items.map(toUserHealth));
      const total = Array.isArray(data) ? items.length : (data.total ?? users.length);
      if (Array.isArray(data) || items.length === 0 || users.length >= total) break;
    }
    return { users, metricsAvailable: true };
  } catch (error) {
    if (!hasStatus(error, 404)) throw error;
    const { data } = await api.get<User[]>('/admin/users');
    return { users: data.filter((user) => !user.is_deleted).map(fromAccount), metricsAvailable: false };
  }
}

// ---------- AL-274 admin actions: wipe (FR-073 / AL-262) and un-quarantine (FR-074 / AL-268) ----------

// Maps the wipe response onto WipeSummary; missing counts become 0.
export function toWipeSummary(userId: string, raw: RawHealth): WipeSummary {
  const count = (value: unknown) => num(value) ?? 0;
  return {
    target_user_id: str(raw.target_user_id) ?? userId,
    documents_deleted: count(raw.documents_deleted),
    collections_deleted: count(raw.collections_deleted),
    conversations_deleted: count(raw.conversations_deleted),
    public_files_deleted: count(raw.public_files_deleted),
    public_vectors_deleted: count(raw.public_vectors_deleted),
    private_collection_deleted: raw.private_collection_deleted === true,
    private_storage_deleted: raw.private_storage_deleted === true,
    already_clean: raw.already_clean === true,
    is_retry: raw.is_retry === true,
  };
}

/**
 * Deletes all of one user's data. The backend only needs `confirm: true`;
 * typing the user's email is checked in the confirmation dialog before this runs.
 */
export async function wipeUser(userId: string): Promise<WipeSummary> {
  const { data } = await api.post<RawHealth>(`/admin/users/${encodeURIComponent(userId)}/wipe`, { confirm: true });
  return toWipeSummary(userId, data ?? {});
}

/** Lifts a quarantine after an admin has reviewed the account. */
export async function unquarantineUser(userId: string): Promise<void> {
  await api.post(`/admin/users/${encodeURIComponent(userId)}/unquarantine`);
}

// ---------- FR-085 / AL-351: per-user storage limit ----------

export interface StorageLimitResult {
  storage_limit_bytes: number;
  storage_limit_is_default: boolean;
  storage_used_bytes: number;
}

/** Sets one user's storage limit in bytes, or `null` to put them back on the default. */
export async function setStorageLimit(userId: string, limitBytes: number | null): Promise<StorageLimitResult> {
  const { data } = await api.put<StorageLimitResult>(
    `/admin/users/${encodeURIComponent(userId)}/storage-limit`,
    { storage_limit_bytes: limitBytes },
  );
  return data;
}

// ---------- Admin ChromaDB dashboard (/api/v1/admin/chromadb) ----------

export async function getChromaStatus(): Promise<ChromaStatus> {
  const { data } = await api.get<ChromaStatus>('/admin/chromadb/status');
  return data;
}

export async function reconnectChroma(): Promise<ChromaStatus> {
  const { data } = await api.post<ChromaStatus>('/admin/chromadb/reconnect');
  return data;
}

export interface ChromaCollectionsQuery {
  kind?: ChromaCollectionKind | '';
  q?: string;
}

export async function getChromaCollections(
  query: ChromaCollectionsQuery = {},
): Promise<ChromaCollectionsResponse> {
  const params: Record<string, string> = {};
  if (query.kind) params.kind = query.kind;
  if (query.q?.trim()) params.q = query.q.trim();
  const { data } = await api.get<ChromaCollectionsResponse>('/admin/chromadb/collections', { params });
  return data;
}

export async function getChromaCollectionDetail(
  collectionName: string,
  sampleLimit?: number,
): Promise<ChromaCollectionDetail> {
  const params: Record<string, number> = {};
  if (typeof sampleLimit === 'number') params.sample_limit = sampleLimit;
  const { data } = await api.get<ChromaCollectionDetail>(
    `/admin/chromadb/collections/${encodeURIComponent(collectionName)}`,
    { params },
  );
  return data;
}

export async function deleteChromaCollection(collectionName: string): Promise<ChromaActionResponse> {
  const { data } = await api.delete<ChromaActionResponse>(
    `/admin/chromadb/collections/${encodeURIComponent(collectionName)}`,
    { params: { confirm: true } },
  );
  return data;
}

export async function getChromaIntegrity(): Promise<ChromaIntegrityReport> {
  const { data } = await api.get<ChromaIntegrityReport>('/admin/chromadb/integrity');
  return data;
}

export interface ChromaDocumentsQuery {
  kind?: ChromaCollectionKind | '';
  q?: string;
  since?: string;
  until?: string;
  before?: string;
  after?: string;
}

export async function getChromaDocuments(
  query: ChromaDocumentsQuery = {},
): Promise<ChromaDocumentsResponse> {
  const params: Record<string, string> = {};
  if (query.kind) params.kind = query.kind;
  if (query.q?.trim()) params.q = query.q.trim();
  if (query.since) params.since = query.since;
  if (query.until) params.until = query.until;
  if (query.before) params.before = query.before;
  if (query.after) params.after = query.after;
  const { data } = await api.get<ChromaDocumentsResponse>('/admin/chromadb/documents', { params });
  return data;
}

export async function getChromaDocumentDetail(
  collectionName: string,
  documentId: string,
): Promise<ChromaDocumentDetail> {
  const { data } = await api.get<ChromaDocumentDetail>(
    `/admin/chromadb/documents/${encodeURIComponent(collectionName)}/${encodeURIComponent(documentId)}`,
  );
  return data;
}

export async function bulkDeleteChromaDocuments(
  targets: ChromaDocumentTarget[],
): Promise<ChromaActionResponse> {
  const { data } = await api.post<ChromaActionResponse>('/admin/chromadb/documents/bulk-delete', {
    targets,
    confirm: true,
  });
  return data;
}

export async function bulkDownloadChromaDocuments(
  targets: ChromaDocumentTarget[],
  format: 'json' | 'jsonl' = 'json',
): Promise<Blob> {
  const { data } = await api.post<Blob>(
    '/admin/chromadb/documents/bulk-download',
    { targets, format },
    { responseType: 'blob' },
  );
  return data;
}
