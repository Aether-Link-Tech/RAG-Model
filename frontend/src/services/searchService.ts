// Live search while typing (FR-097): POST /retrieval/live
// Direct chunk retrieval: POST /retrieval/query
import api from './api';
import { USE_MOCK } from './config';
import { mockDocuments, wait } from './mockData';
import type {
  LiveSearchResponse,
  RetrievalQueryRequest,
  RetrievalQueryResponse,
} from '../types';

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

export async function queryRetrieval(
  payload: RetrievalQueryRequest,
  signal?: AbortSignal,
): Promise<RetrievalQueryResponse> {
  if (USE_MOCK) {
    await wait(150);
    const q = payload.query.trim().toLowerCase();
    const topK = payload.top_k ?? 10;
    const mode = payload.mode ?? 'hybrid';
    const includePublic = payload.include_public ?? true;
    const includePrivate = payload.include_private ?? true;

    const results = mockDocuments
      .filter((doc) => {
        if (doc.visibility === 'public' && !includePublic) return false;
        if (doc.visibility === 'private' && !includePrivate) return false;
        return !q || doc.filename.toLowerCase().includes(q);
      })
      .slice(0, topK)
      .map((doc, idx) => ({
        chroma_id: `${doc.id}_chunk_0`,
        document: `Demo chunk content for ${doc.filename}.`,
        distance: 0.15,
        score: 0.85,
        relevance: 0.85,
        rank: idx + 1,
        semantic_rank: idx + 1,
        keyword_rank: idx + 1,
        rerank_score: null,
        matched_terms: q ? q.split(/\s+/).filter(Boolean) : [],
        visibility: doc.visibility,
        metadata: { document_id: doc.id, filename: doc.filename, chunk_index: 0 },
        document_id: doc.id,
        filename: doc.filename,
        section: null,
        chunk_index: 0,
        source_type: 'text' as const,
        page: 1,
      }));

    return {
      query: payload.query,
      top_k: topK,
      mode,
      results,
      private_collection_hit: includePrivate && results.some((r) => r.visibility === 'private'),
      took_ms: 1.2,
      no_relevant_results: results.length === 0,
      reranked: false,
      message: results.length ? null : 'No matching chunks found.',
    };
  }
  const { data } = await api.post<RetrievalQueryResponse>('/retrieval/query', payload, { signal });
  return data;
}
