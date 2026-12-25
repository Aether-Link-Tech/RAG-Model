import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AxiosError } from 'axios';

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./api')>()),
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

import api from './api';
import {
  deleteChromaCollection,
  fetchUserHealth,
  getChromaCollectionDetail,
  getChromaCollections,
  getChromaIntegrity,
  getChromaStatus,
  reconnectChroma,
  setStorageLimit,
  toUserHealth,
  toWipeSummary,
  unquarantineUser,
  wipeUser,
} from './adminService';

const get = vi.mocked(api.get);
const post = vi.mocked(api.post);
const del = vi.mocked(api.delete);
const httpError = (status: number) => Object.assign(new AxiosError('Request failed'), { response: { status } });

beforeEach(() => {
  get.mockReset();
  post.mockReset();
  del.mockReset();
});

describe('toUserHealth', () => {
  it('maps the health endpoint row', () => {
    expect(
      toUserHealth({
        id: 'u1', email: 'a@example.com', full_name: 'A', role: 'user', status: 'quarantined',
        document_count: 3, storage_bytes: 2048, storage_limit_bytes: 4096, storage_limit_is_default: false,
        last_activity: '2026-11-20T10:00:00Z',
      }),
    ).toEqual({
      id: 'u1', email: 'a@example.com', full_name: 'A', role: 'user', status: 'quarantined', quarantined: true,
      document_count: 3, storage_bytes: 2048, storage_limit_bytes: 4096, storage_limit_is_default: false,
      last_activity: '2026-11-20T10:00:00Z',
    });
  });

  it('accepts alternative field names and missing values', () => {
    const row = toUserHealth({ id: 'u2', email: 'b@example.com', is_quarantined: true, storage_used_bytes: 10, last_activity_at: null });
    expect(row.quarantined).toBe(true);
    expect(row.storage_bytes).toBe(10);
    expect(row.document_count).toBeNull();
    expect(row.last_activity).toBeNull();
    expect(row.role).toBe('user');
  });
});

describe('fetchUserHealth', () => {
  it('reads every page of the health endpoint', async () => {
    const page = (ids: string[], total: number) => ({
      data: { items: ids.map((id) => ({ id, email: `${id}@example.com`, status: 'active' })), total, limit: 200, offset: 0 },
    });
    get.mockResolvedValueOnce(page(Array.from({ length: 200 }, (_, i) => `u${i}`), 201)).mockResolvedValueOnce(page(['last'], 201));

    const report = await fetchUserHealth();

    expect(report.metricsAvailable).toBe(true);
    expect(report.users).toHaveLength(201);
    expect(get).toHaveBeenNthCalledWith(2, '/admin/users/health', { params: { limit: 200, offset: 200 } });
  });

  it('falls back to the account list when the health endpoint is not deployed', async () => {
    get.mockRejectedValueOnce(httpError(404)).mockResolvedValueOnce({
      data: [
        { id: 'u1', email: 'a@example.com', role: 'admin', created_at: '', is_deleted: false },
        { id: 'u2', email: 'gone@example.com', role: 'user', created_at: '', is_deleted: true },
      ],
    });

    const report = await fetchUserHealth();

    expect(get).toHaveBeenLastCalledWith('/admin/users');
    expect(report.metricsAvailable).toBe(false);
    expect(report.users).toEqual([
      expect.objectContaining({ id: 'u1', role: 'admin', status: null, storage_bytes: null, document_count: null }),
    ]);
  });

  it('does not hide other errors behind the fallback', async () => {
    get.mockRejectedValueOnce(httpError(403));
    await expect(fetchUserHealth()).rejects.toBeInstanceOf(AxiosError);
    expect(get).toHaveBeenCalledTimes(1);
  });
});

describe('toWipeSummary', () => {
  it('maps the backend UserWipeResponse', () => {
    expect(
      toWipeSummary('u1', {
        target_user_id: 'u1', correlation_id: 'c', status: 'active',
        documents_deleted: 4, collections_deleted: 1, conversations_deleted: 2,
        public_files_deleted: 1, public_vectors_deleted: 30, public_image_dirs_deleted: 0,
        private_collection_deleted: true, private_storage_deleted: true, is_retry: false, already_clean: false,
      }),
    ).toEqual({
      target_user_id: 'u1',
      documents_deleted: 4,
      collections_deleted: 1,
      conversations_deleted: 2,
      public_files_deleted: 1,
      public_vectors_deleted: 30,
      private_collection_deleted: true,
      private_storage_deleted: true,
      already_clean: false,
      is_retry: false,
    });
  });

  it('falls back to the requested id and zero counts when fields are missing', () => {
    expect(toWipeSummary('u1', {})).toEqual(
      expect.objectContaining({ target_user_id: 'u1', documents_deleted: 0, private_storage_deleted: false, already_clean: false }),
    );
  });
});

describe('wipeUser', () => {
  it('posts confirm: true and returns the summary', async () => {
    post.mockResolvedValueOnce({ data: { target_user_id: 'u1', documents_deleted: 2, conversations_deleted: 1 } });

    const summary = await wipeUser('u1');

    expect(post).toHaveBeenCalledWith('/admin/users/u1/wipe', { confirm: true });
    expect(summary).toEqual(expect.objectContaining({ target_user_id: 'u1', documents_deleted: 2, conversations_deleted: 1 }));
  });

  it('passes server errors through so the page can show them', async () => {
    post.mockRejectedValueOnce(httpError(403));
    await expect(wipeUser('u1')).rejects.toBeInstanceOf(AxiosError);
  });
});

describe('unquarantineUser', () => {
  it('posts to the un-quarantine endpoint', async () => {
    post.mockResolvedValueOnce({ data: {} });
    await unquarantineUser('u1');
    expect(post).toHaveBeenCalledWith('/admin/users/u1/unquarantine');
  });
});

describe('setStorageLimit', () => {
  it('sends the limit in bytes, or null for the default', async () => {
    const put = vi.mocked(api.put);
    put.mockResolvedValue({ data: { storage_limit_bytes: 5, storage_limit_is_default: false, storage_used_bytes: 1 } });

    await setStorageLimit('u 1', 5 * 1024 * 1024);
    await setStorageLimit('u 1', null);

    expect(put).toHaveBeenNthCalledWith(1, '/admin/users/u%201/storage-limit', { storage_limit_bytes: 5 * 1024 * 1024 });
    expect(put).toHaveBeenNthCalledWith(2, '/admin/users/u%201/storage-limit', { storage_limit_bytes: null });
  });
});

describe('ChromaDB admin service', () => {
  it('gets ChromaDB status and posts reconnect', async () => {
    const status = { status: 'connected', host: 'chromadb', port: 8000 };
    get.mockResolvedValueOnce({ data: status });
    post.mockResolvedValueOnce({ data: status });

    expect(await getChromaStatus()).toEqual(status);
    expect(get).toHaveBeenCalledWith('/admin/chromadb/status');

    expect(await reconnectChroma()).toEqual(status);
    expect(post).toHaveBeenCalledWith('/admin/chromadb/reconnect');
  });

  it('fetches collections with optional kind and search query', async () => {
    get.mockResolvedValueOnce({ data: { items: [], total: 0 } });
    await getChromaCollections();
    expect(get).toHaveBeenLastCalledWith('/admin/chromadb/collections', { params: {} });

    get.mockResolvedValueOnce({ data: { items: [], total: 0 } });
    await getChromaCollections({ kind: 'private', q: '  user-1 ' });
    expect(get).toHaveBeenLastCalledWith('/admin/chromadb/collections', {
      params: { kind: 'private', q: 'user-1' },
    });
  });

  it('fetches collection detail with encoded name and optional sample_limit', async () => {
    get.mockResolvedValueOnce({ data: { name: 'a/b' } });
    await getChromaCollectionDetail('a/b', 10);
    expect(get).toHaveBeenCalledWith('/admin/chromadb/collections/a%2Fb', { params: { sample_limit: 10 } });
  });

  it('deletes a collection with confirm=true', async () => {
    del.mockResolvedValueOnce({ data: { success: true, message: 'Deleted' } });
    await deleteChromaCollection('priv/col');
    expect(del).toHaveBeenCalledWith('/admin/chromadb/collections/priv%2Fcol', { params: { confirm: true } });
  });

  it('fetches the integrity report', async () => {
    const report = { available: false, issues_count: 0, critical_count: 0, issues: [] };
    get.mockResolvedValueOnce({ data: report });
    expect(await getChromaIntegrity()).toEqual(report);
    expect(get).toHaveBeenCalledWith('/admin/chromadb/integrity');
  });
});
