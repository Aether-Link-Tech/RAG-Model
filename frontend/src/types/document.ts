// Mirrors DocumentResponse in backend/app/schemas/document.py
// 'queued' waits for a processing slot (FR-087); 'pending' is the older name for it.
// 'scanning': the staged upload is being checked for malware; 'rejected': malware was found
// and the file was quarantined (FR-091). A rejected document cannot be retried or opened.
export type DocumentStatus =
  | 'pending'
  | 'queued'
  | 'scanning'
  | 'processing'
  | 'indexed'
  | 'failed'
  | 'rejected';

export type DocumentVisibility = 'private' | 'public';

export interface Document {
  id: string;
  filename: string;
  mime_type: string;
  file_size: number;
  file_hash: string;
  status: DocumentStatus;
  visibility: DocumentVisibility;
  showcase?: boolean; // admin made this public document available on the landing page
  is_owner: boolean;
  user_id: string | null; // null for other users' public documents (privacy)
  collection_id?: string | null; // owner's collection (FR-012); null = Uncategorized
  error_message: string | null;
  /** A safe preview copy exists (FR-091 / AL-376); the viewer shows only that copy. */
  has_preview?: boolean;
  created_at: string;
  updated_at: string | null;
}

// Mirrors UploadCheckResponse in backend/app/schemas/document.py
export interface UploadCheckFileResult {
  name: string;
  size: number;
  ok: boolean;
  reason: string | null;
}

export interface UploadCheckResponse {
  max_files_per_batch: number;
  max_file_size: number;
  storage_limit: number;
  storage_used: number;
  storage_left: number | null;
  uploads_left: number | null;
  upload_bytes_left: number | null;
  files: UploadCheckFileResult[];
}
