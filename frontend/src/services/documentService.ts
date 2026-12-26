// Documents API (FR-008 upload, FR-009 view/download, FR-010 update, FR-011 delete)
import api from './api';
import { USE_MOCK } from './config';
import { mockDocuments, wait } from './mockData';
import type { Document, DocumentVisibility, UploadCheckResponse } from '../types';

export async function listDocuments(): Promise<Document[]> {
  if (USE_MOCK) {
    await wait(500);
    return [...mockDocuments];
  }
  const { data } = await api.get<Document[]>('/documents');
  return data;
}

export async function getDocument(id: string): Promise<Document> {
  if (USE_MOCK) {
    const doc = mockDocuments.find((d) => d.id === id);
    if (!doc) throw new Error('Document not found');
    return doc;
  }
  const { data } = await api.get<Document>(`/documents/${id}`);
  return data;
}

export async function uploadCheck(files: { name: string; size: number }[] = []): Promise<UploadCheckResponse> {
  if (USE_MOCK) {
    const used = mockDocuments.reduce((sum, d) => sum + d.file_size, 0);
    const limit = 1024 * 1024 * 1024;
    return {
      max_files_per_batch: 10,
      max_file_size: 25 * 1024 * 1024,
      storage_limit: limit,
      storage_used: used,
      storage_left: Math.max(0, limit - used),
      uploads_left: 20,
      upload_bytes_left: 2 * 1024 * 1024 * 1024,
      files: files.map((f) => ({ name: f.name, size: f.size, ok: true, reason: null })),
    };
  }
  const { data } = await api.post<UploadCheckResponse>('/documents/upload-check', { files });
  return data;
}

export async function uploadDocument(
  file: File,
  visibility: DocumentVisibility,
  onProgress?: (percent: number) => void,
  collectionId?: string | null,
): Promise<Document> {
  if (USE_MOCK) {
    for (let p = 0; p <= 100; p += 20) {
      onProgress?.(p);
      await wait(120);
    }
    const doc: Document = {
      id: crypto.randomUUID(),
      filename: file.name,
      mime_type: file.type || 'text/plain',
      file_size: file.size,
      file_hash: '0'.repeat(64),
      status: 'indexed',
      visibility,
      is_owner: true,
      user_id: 'mock',
      error_message: null,
      created_at: new Date().toISOString(),
      updated_at: null,
    };
    mockDocuments.unshift(doc);
    return doc;
  }

  const form = new FormData();
  form.append('file', file);
  form.append('visibility', visibility);
  if (collectionId) form.append('collection_id', collectionId);
  const { data } = await api.post<Document>('/documents', form, {
    onUploadProgress: (event) => {
      if (event.total) onProgress?.(Math.round((event.loaded / event.total) * 100));
    },
  });
  return data;
}

export async function renameDocument(id: string, filename: string): Promise<Document> {
  if (USE_MOCK) {
    const doc = mockDocuments.find((d) => d.id === id)!;
    doc.filename = filename;
    return { ...doc };
  }
  const form = new FormData();
  form.append('filename', filename);
  const { data } = await api.put<Document>(`/documents/${id}`, form);
  return data;
}

export async function replaceDocument(id: string, file: File, onProgress?: (percent: number) => void): Promise<Document> {
  if (USE_MOCK) {
    const doc = mockDocuments.find((d) => d.id === id)!;
    Object.assign(doc, { filename: file.name, file_size: file.size, status: 'indexed' as const });
    return { ...doc };
  }
  const form = new FormData();
  form.append('file', file);
  const { data } = await api.put<Document>(`/documents/${id}`, form, {
    onUploadProgress: (event) => {
      if (event.total) onProgress?.(Math.round((event.loaded / event.total) * 100));
    },
  });
  return data;
}

export async function retryDocument(id: string): Promise<Document> {
  if (USE_MOCK) {
    const doc = mockDocuments.find((d) => d.id === id);
    if (!doc) throw new Error('Document not found');
    Object.assign(doc, {
      status: 'processing' as const,
      error_message: null,
      updated_at: new Date().toISOString(),
    });
    return { ...doc };
  }
  const { data } = await api.post<Document>(`/documents/${id}/retry`);
  return data;
}

export async function deleteDocument(id: string): Promise<void> {
  if (USE_MOCK) {
    const index = mockDocuments.findIndex((d) => d.id === id);
    if (index >= 0) mockDocuments.splice(index, 1);
    return;
  }
  await api.delete(`/documents/${id}`);
}

// POST /documents/{id}/publish (FR-082 / AL-185): owner only, indexed private documents.
// The backend copies the document to the shared pool and removes the private one, so the
// response is a NEW public document with a NEW id. 404 not yours, 409 already public /
// duplicate public content / not indexed yet. `warning` = published, but cleanup failed.
export async function publishDocument(id: string): Promise<Document & { warning?: string | null }> {
  if (USE_MOCK) {
    await wait(700);
    const index = mockDocuments.findIndex((d) => d.id === id);
    const published: Document = { ...mockDocuments[index], id: crypto.randomUUID(), visibility: 'public', updated_at: new Date().toISOString() };
    mockDocuments.splice(index, 1, published);
    return published;
  }
  const { data } = await api.post<Document & { warning?: string | null }>(`/documents/${id}/publish`);
  return data;
}

export const VIEWABLE_MIME_TYPES = new Set([
  'application/pdf',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/xml',
  'image/png',
  'image/jpeg',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
]);

export function isViewableDocument(doc: Pick<Document, 'mime_type' | 'filename'>): boolean {
  if (VIEWABLE_MIME_TYPES.has(doc.mime_type)) return true;
  const lower = doc.filename.toLowerCase();
  return (
    lower.endsWith('.pdf') ||
    lower.endsWith('.txt') ||
    lower.endsWith('.md') ||
    lower.endsWith('.csv') ||
    lower.endsWith('.xml') ||
    lower.endsWith('.png') ||
    lower.endsWith('.jpg') ||
    lower.endsWith('.jpeg') ||
    lower.endsWith('.docx') ||
    lower.endsWith('.xls') ||
    lower.endsWith('.xlsx') ||
    lower.endsWith('.pptx')
  );
}

export interface DocumentContentPayload {
  data: ArrayBuffer;
  mimeType: string;
}

// Fetches owned PDF/TXT bytes inline via the authenticated Axios client (never exposes a public URL).
export async function fetchDocumentContent(
  id: string,
  signal?: AbortSignal,
): Promise<DocumentContentPayload> {
  if (USE_MOCK) {
    const doc = mockDocuments.find((d) => d.id === id);
    const sample = `Demo content of ${doc?.filename ?? id}\n\nThis is mock plain-text content for the Document Viewer.`;
    const encoded = new TextEncoder().encode(sample);
    return {
      data: encoded.buffer.slice(encoded.byteOffset, encoded.byteOffset + encoded.byteLength),
      mimeType: 'text/plain',
    };
  }
  const response = await api.get<ArrayBuffer>(`/documents/${encodeURIComponent(id)}/content`, {
    responseType: 'arraybuffer',
    signal,
  });
  const rawHeader = String(response.headers['content-type'] ?? '');
  const mimeType = rawHeader.split(';')[0].trim().toLowerCase() || 'application/octet-stream';
  return { data: response.data, mimeType };
}

// Streams the original file and triggers a browser download (no public URL is exposed).
export async function downloadDocument(doc: Document): Promise<void> {
  if (USE_MOCK) {
    saveBlob(new Blob([`Demo content of ${doc.filename}`], { type: 'text/plain' }), doc.filename);
    return;
  }
  const response = await api.get<Blob>(`/documents/${doc.id}/download`, { responseType: 'blob' });
  saveBlob(response.data, doc.filename);
}

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
