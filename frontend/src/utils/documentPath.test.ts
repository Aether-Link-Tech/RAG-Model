import { describe, expect, it } from 'vitest';
import { documentPath } from './documentPath';
import type { Document } from '../types';

const doc = (over: Partial<Document>) =>
  ({ id: 'd1', filename: 'Plan.pdf', mime_type: 'application/pdf', status: 'indexed', is_owner: true, ...over }) as Document;

describe('documentPath', () => {
  it('opens the file itself when it is ready', () => {
    expect(documentPath(doc({}))).toBe('/documents/d1/view');
  });

  it('opens the details while it is processed, after a failure, or when it belongs to someone else', () => {
    expect(documentPath(doc({ status: 'processing' }))).toBe('/documents?doc=d1');
    expect(documentPath(doc({ status: 'failed' }))).toBe('/documents?doc=d1');
    expect(documentPath(doc({ is_owner: false }))).toBe('/documents?doc=d1');
  });
});
