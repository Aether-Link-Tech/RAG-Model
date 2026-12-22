import { describe, expect, it } from 'vitest';
import { describeUploadError, precheck } from './uploadErrors';
import { MAX_UPLOAD_BYTES } from '../services/config';

const httpError = (status: number, detail: string) =>
  Object.assign(new Error(detail), { isAxiosError: true, response: { status, data: { detail } } });

describe('describeUploadError (FR-068)', () => {
  it('maps ClamAV 422 to a malware rejection', () => {
    const r = describeUploadError(httpError(422, 'Malware was detected. The file was quarantined and the upload was blocked.'));
    expect(r).toMatchObject({ kind: 'malware', security: true, retryable: false });
    expect(r.reason).toMatch(/virus detected/i);
  });

  it('maps MIME mismatch to a disguised-file rejection', () => {
    expect(describeUploadError(httpError(400, 'File content does not match the .pdf extension.')).kind).toBe('disguised');
  });

  it('maps hidden extensions to a security rejection', () => {
    const r = describeUploadError(httpError(400, 'Suspicious double extension. Remove the dangerous extension'));
    expect(r).toMatchObject({ kind: 'extension', security: true });
  });

  it('maps scanner outage (503) to a retryable rejection', () => {
    expect(describeUploadError(httpError(503, 'Malware scanning is temporarily unavailable.'))).toMatchObject({
      kind: 'scanner',
      retryable: true,
    });
  });

  it('keeps the server message for duplicates (409)', () => {
    const r = describeUploadError(httpError(409, 'A private document with this content hash already exists in your workspace.'));
    expect(r.kind).toBe('duplicate');
    expect(r.reason).toContain('already exists');
  });

  it('names the existing document for near-duplicates (FR-081)', () => {
    const r = describeUploadError(
      httpError(409, 'A public document with very similar content already exists (78% similar): “handbook.pdf”. You can use that document.'),
    );
    expect(r).toMatchObject({ kind: 'duplicate', title: 'Similar document already exists' });
    expect(r.reason).toContain('handbook.pdf');
  });

  it('reports network failures as retryable', () => {
    const r = describeUploadError(Object.assign(new Error('Network Error'), { isAxiosError: true }));
    expect(r).toMatchObject({ kind: 'network', retryable: true });
  });

  it('keeps the space left for a full storage (413, FR-087)', () => {
    const r = describeUploadError(httpError(413, 'Not enough storage. This file needs 30 MB, but you have 10 MB left of your 1 GB.'));
    expect(r).toMatchObject({ kind: 'storage', title: 'Not enough storage', retryable: false });
    expect(r.reason).toContain('10 MB left of your 1 GB');
  });

  it('keeps the waiting time for the upload rate limit (429, FR-087)', () => {
    const r = describeUploadError(httpError(429, 'Upload limit reached: 20 files per 10 minutes. Try again in 4 minutes.'));
    expect(r).toMatchObject({ kind: 'rate', title: 'Upload limit reached', retryable: true });
    expect(r.reason).toContain('Try again in 4 minutes');
  });

  it('does not blame the malware scanner when the rate limit store is down (503)', () => {
    const r = describeUploadError(httpError(503, 'Upload limits cannot be checked right now. Please try again in a moment.'));
    expect(r).toMatchObject({ kind: 'other', retryable: true, security: false });
    expect(r.reason).toContain('Upload limits cannot be checked');
  });
});

describe('precheck', () => {
  it('refuses unsupported, empty and too large files before sending', () => {
    expect(precheck(new File(['x'], 'tool.exe'))?.kind).toBe('type');
    expect(precheck(new File([], 'empty.pdf'))?.kind).toBe('empty');
    expect(precheck(new File([new Uint8Array(MAX_UPLOAD_BYTES + 1)], 'big.pdf'))?.kind).toBe('size');
    expect(precheck(new File(['ok'], 'Report.PDF'))).toBeNull();
  });
});
