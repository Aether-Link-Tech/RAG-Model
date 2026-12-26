import { isViewableDocument } from '../services/documentService';
import type { Document } from '../types';

/**
 * Where a click on a document should go: the file itself when it is ready and yours,
 * otherwise its details on the Documents page (still being processed, or it failed).
 */
export function documentPath(doc: Document): string {
  return doc.is_owner && doc.status === 'indexed' && isViewableDocument(doc)
    ? `/documents/${doc.id}/view`
    : `/documents?doc=${encodeURIComponent(doc.id)}`;
}
