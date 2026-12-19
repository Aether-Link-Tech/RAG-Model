// Live search while typing (FR-097): POST /retrieval/live
import api from './api';
import { USE_MOCK } from './config';
import { mockDocuments, wait } from './mockData';
import type { LiveSearchResponse } from '../types';

export async function liveSearch(query: string, signal?: AbortSignal, limit = 8): Promise<LiveSearchResponse> {
  if (USE_MOCK) {
    await wait(150);
    const q = query.trim().toLowerCase();
    const results = mockDocuments
      .filter((doc) => doc.filename.toLowerCase().includes(q))
      .slice(0, limit)
      .map((doc) => ({
        document_id: doc.id,
        filename: doc.filename,
        visibility: doc.visibility,
        is_owner: doc.is_owner,
        page: 1,
        section: null,
        chunk_index: 0,
        source_type: 'text' as const,
        snippet: `Demo passage of ${doc.filename}`,
        text: `Demo passage of ${doc.filename}. This is mock text for the live search preview.`,
        matched_terms: [],
        relevance: 0.5,
      }));
    return { query, mode: 'keyword', took_ms: 1, results, message: results.length ? null : 'No matching documents.' };
  }
  const { data } = await api.post<LiveSearchResponse>('/retrieval/live', { query, limit }, { signal });
  return data;
}
