// Mirrors LiveSearchResponse in backend/app/schemas/live_search.py (FR-097)
import type { DocumentVisibility } from './document';

export interface LiveSearchHit {
  document_id: string;
  filename: string | null;
  visibility: DocumentVisibility;
  is_owner: boolean; // only the owner can open the file itself
  page: number | null;
  section: string | null;
  chunk_index: number | null;
  source_type: 'text' | 'ocr';
  snippet: string; // short window around the first matched word
  text: string; // whole passage, for the preview
  matched_terms: string[];
  relevance: number;
}

export interface LiveSearchResponse {
  query: string;
  mode: 'keyword' | 'hybrid';
  took_ms: number;
  results: LiveSearchHit[];
  message: string | null;
}
