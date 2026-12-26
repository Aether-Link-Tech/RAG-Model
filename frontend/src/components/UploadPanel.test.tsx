// AL-359 (FR-087): multi-file upload list.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import UploadPanel from './UploadPanel';
import { ToastProvider } from './Toast';
import { UploadManagerProvider } from './UploadManager';
import { POLL_INTERVAL_MS } from '../hooks/useUploadQueue';
import type { Document, UploadCheckResponse } from '../types';

vi.mock('../services/documentService', () => ({
  uploadCheck: vi.fn(),
  uploadDocument: vi.fn(),
  getDocument: vi.fn(),
  retryDocument: vi.fn(),
}));

import * as docs from '../services/documentService';

const doc = (over: Partial<Document>): Document => ({
  id: 'd', filename: 'a.pdf', mime_type: 'application/pdf', file_size: 3, file_hash: 'f'.repeat(64),
  status: 'indexed', visibility: 'private', is_owner: true, user_id: 'me', error_message: null,
  created_at: '', updated_at: null, ...over,
});

const file = (name: string, type = 'application/pdf') => new File(['abc'], name, { type });

const checkOk = (files: { name: string; size: number }[]): UploadCheckResponse => ({
  max_files_per_batch: 10,
  max_file_size: 25 * 1024 * 1024,
  storage_limit: 1024 ** 3,
  storage_used: 0,
  storage_left: 1024 ** 3,
  uploads_left: 20,
  upload_bytes_left: 2 * 1024 ** 3,
  files: files.map((f) => ({ ...f, ok: true, reason: null })),
});

const httpError = (status: number, detail: string) =>
  Object.assign(new Error(detail), { isAxiosError: true, response: { status, data: { detail } } });

function renderPanel() {
  const onUploaded = vi.fn();
  const onUpdated = vi.fn();
  render(
    <ToastProvider>
      <UploadManagerProvider userId="me">
        <UploadPanel onUploaded={onUploaded} onUpdated={onUpdated} />
      </UploadManagerProvider>
    </ToastProvider>,
    { wrapper: MemoryRouter },
  );
  return { onUploaded, onUpdated, input: screen.getByTestId('file-input') };
}

const rows = () => screen.getAllByTestId('upload-row');

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(docs.uploadCheck).mockImplementation(async (files = []) => checkOk(files));
  vi.mocked(docs.uploadDocument).mockImplementation(async (f, visibility) =>
    doc({ id: `id-${f.name}`, filename: f.name, visibility }),
  );
});

afterEach(() => {
  vi.useRealTimers();
});

describe('UploadPanel: multi-file upload (AL-359)', () => {
  it('uploads several files with one row each, after checking the batch first', async () => {
    const { onUploaded, input } = renderPanel();
    await userEvent.upload(input, [file('a.pdf'), file('b.txt', 'text/plain'), file('c.pdf'), file('d.pdf')]);
    expect(rows()).toHaveLength(4);

    await userEvent.click(screen.getByRole('button', { name: 'Remove d.pdf' }));
    expect(rows()).toHaveLength(3);

    await userEvent.click(screen.getByRole('button', { name: /upload 3 documents/i }));
    expect(await screen.findByText('3 files were uploaded.')).toBeInTheDocument();

    expect(docs.uploadCheck).toHaveBeenCalledWith([
      { name: 'a.pdf', size: 3 },
      { name: 'b.txt', size: 3 },
      { name: 'c.pdf', size: 3 },
    ]);
    expect(vi.mocked(docs.uploadDocument).mock.calls.map((call) => call[0].name)).toEqual(['a.pdf', 'b.txt', 'c.pdf']);
    expect(onUploaded).toHaveBeenCalledTimes(3);
    for (const row of rows()) expect(within(row).getByTestId('status-badge')).toHaveTextContent('Ready');

    await userEvent.click(screen.getByRole('button', { name: /clear finished/i }));
    expect(screen.queryAllByTestId('upload-row')).toHaveLength(0);
  });

  it('sends one file at a time and shows its upload %', async () => {
    let finishFirst!: (value: Document) => void;
    vi.mocked(docs.uploadDocument).mockImplementationOnce((_f, _v, onProgress) => {
      onProgress?.(40);
      return new Promise<Document>((resolve) => {
        finishFirst = resolve;
      });
    });
    const { input } = renderPanel();
    await userEvent.upload(input, [file('a.pdf'), file('b.pdf')]);
    await userEvent.click(screen.getByRole('button', { name: /upload 2 documents/i }));

    const bar = await screen.findByRole('progressbar', { name: 'Uploading a.pdf' });
    expect(bar).toHaveAttribute('aria-valuenow', '40');
    expect(within(rows()[0]).getByRole('progressbar')).toHaveAttribute('aria-valuenow', '40');
    expect(rows()[0]).toHaveTextContent('40%');
    expect(within(rows()[1]).getByTestId('upload-row-stage')).toHaveTextContent('Waiting');
    expect(docs.uploadDocument).toHaveBeenCalledTimes(1);

    await act(async () => finishFirst(doc({ id: '1', filename: 'a.pdf' })));
    await waitFor(() => expect(docs.uploadDocument).toHaveBeenCalledTimes(2));
  });

  it('keeps going when one file fails, and the failed file can be retried', async () => {
    vi.mocked(docs.uploadDocument)
      .mockImplementationOnce(async (f) => doc({ id: '1', filename: f.name }))
      .mockRejectedValueOnce(httpError(503, 'Malware scanning is temporarily unavailable. Please retry the upload.'))
      .mockImplementationOnce(async (f) => doc({ id: '3', filename: f.name }));
    const { onUploaded, input } = renderPanel();
    await userEvent.upload(input, [file('a.pdf'), file('b.pdf'), file('c.pdf')]);
    await userEvent.click(screen.getByRole('button', { name: /upload 3 documents/i }));

    expect(await screen.findByText(/1 of 3 files had a problem/i)).toBeInTheDocument();
    expect(within(rows()[1]).getByTestId('upload-row-error')).toHaveTextContent(/security scan unavailable/i);
    expect(within(rows()[0]).getByTestId('status-badge')).toHaveTextContent('Ready');
    expect(within(rows()[2]).getByTestId('status-badge')).toHaveTextContent('Ready');

    await userEvent.click(screen.getByRole('button', { name: 'Retry b.pdf' }));
    await waitFor(() => expect(within(rows()[1]).getByTestId('status-badge')).toHaveTextContent('Ready'));
    expect(vi.mocked(docs.uploadDocument).mock.calls[3][0].name).toBe('b.pdf');
    expect(onUploaded).toHaveBeenCalledTimes(3);
  });

  it('sends only the files the upload check accepts', async () => {
    vi.mocked(docs.uploadCheck).mockImplementationOnce(async (files = []) => ({
      ...checkOk(files),
      files: files.map((f, i) => ({ ...f, ok: i !== 1, reason: i === 1 ? 'Invalid file name.' : null })),
    }));
    const { input } = renderPanel();
    await userEvent.upload(input, [file('a.pdf'), file('b.pdf'), file('c.pdf')]);
    await userEvent.click(screen.getByRole('button', { name: /upload 3 documents/i }));

    expect(await screen.findByText(/1 of 3 files had a problem/i)).toBeInTheDocument();
    expect(vi.mocked(docs.uploadDocument).mock.calls.map((call) => call[0].name)).toEqual(['a.pdf', 'c.pdf']);
    expect(within(rows()[1]).getByTestId('upload-row-error')).toHaveTextContent('Invalid file name.');
    expect(within(rows()[1]).queryByRole('button', { name: /retry/i })).not.toBeInTheDocument();
  });

  it('sends nothing when the whole batch does not fit into the storage left', async () => {
    vi.mocked(docs.uploadCheck).mockRejectedValueOnce(
      httpError(413, 'Not enough storage. These files need 30 MB, but you have 10 MB left of your 1 GB.'),
    );
    const { input } = renderPanel();
    await userEvent.upload(input, [file('a.pdf'), file('b.pdf')]);
    await userEvent.click(screen.getByRole('button', { name: /upload 2 documents/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent('you have 10 MB left of your 1 GB');
    expect(docs.uploadDocument).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: /upload 2 documents/i })).toBeEnabled();
  });

  it('adds at most 10 files at a time', async () => {
    const { input } = renderPanel();
    await userEvent.upload(input, Array.from({ length: 12 }, (_, i) => file(`f${i}.pdf`)));
    expect(rows()).toHaveLength(10);
    expect(screen.getByRole('alert')).toHaveTextContent('You can upload up to 10 files at a time. 2 files were not added.');
    expect(screen.getByRole('button', { name: /upload 10 documents/i })).toBeEnabled();
  });

  it('marks unsupported files at once and does not send them', async () => {
    const user = userEvent.setup({ applyAccept: false });
    const { input } = renderPanel();
    await user.upload(input, [file('tool.exe', 'application/octet-stream'), file('a.pdf')]);
    expect(within(rows()[0]).getByTestId('upload-row-error')).toHaveTextContent(/unsupported file type/i);

    await user.click(screen.getByRole('button', { name: /^upload document$/i }));
    await waitFor(() => expect(docs.uploadDocument).toHaveBeenCalledTimes(1));
    expect(docs.uploadCheck).toHaveBeenCalledWith([{ name: 'a.pdf', size: 3 }]);
  });

  it('uses the chosen visibility for every file in the batch', async () => {
    const { input } = renderPanel();
    await userEvent.upload(input, [file('a.pdf'), file('b.pdf')]);
    await userEvent.click(screen.getByRole('radio', { name: /public/i }));
    await userEvent.click(screen.getByRole('button', { name: /upload 2 documents/i }));
    await screen.findByText('2 files were uploaded.');

    expect(vi.mocked(docs.uploadDocument).mock.calls.map((call) => call[1])).toEqual(['public', 'public']);
    expect(screen.getByRole('radio', { name: /private/i })).toHaveAttribute('aria-checked', 'true');
  });

  it('follows processing until the document is ready, then stops asking', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    vi.mocked(docs.uploadDocument).mockResolvedValueOnce(doc({ id: 'q', status: 'queued' }));
    vi.mocked(docs.getDocument)
      .mockResolvedValueOnce(doc({ id: 'q', status: 'processing' }))
      .mockResolvedValue(doc({ id: 'q', status: 'indexed' }));
    const { onUploaded, onUpdated, input } = renderPanel();
    await userEvent.upload(input, file('a.pdf'));
    await userEvent.click(screen.getByRole('button', { name: /^upload document$/i }));
    expect(await screen.findByTestId('status-badge')).toHaveTextContent('Queued');
    expect(onUploaded).toHaveBeenCalledTimes(1);

    await act(() => vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS));
    await waitFor(() => expect(screen.getByTestId('status-badge')).toHaveTextContent('Processing'));
    await act(() => vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS));
    await waitFor(() => expect(screen.getByTestId('status-badge')).toHaveTextContent('Ready'));

    expect(docs.getDocument).toHaveBeenCalledWith('q');
    // Status changes are reported as updates, not as new uploads.
    expect(onUploaded).toHaveBeenCalledTimes(1);
    expect(onUpdated).toHaveBeenCalledTimes(2);
    expect(onUpdated).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'q', status: 'indexed' }));
    await act(() => vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3));
    expect(docs.getDocument).toHaveBeenCalledTimes(2);
  });

  it('shows the background malware scan, then Ready for a clean file (FR-091)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    vi.mocked(docs.uploadDocument).mockResolvedValueOnce(doc({ id: 'c', status: 'queued' }));
    vi.mocked(docs.getDocument)
      .mockResolvedValueOnce(doc({ id: 'c', status: 'scanning' }))
      .mockResolvedValue(doc({ id: 'c', status: 'indexed' }));
    const { input } = renderPanel();
    await userEvent.upload(input, file('a.pdf'));
    await userEvent.click(screen.getByRole('button', { name: /^upload document$/i }));
    expect(await screen.findByTestId('status-badge')).toHaveTextContent('Queued');

    await act(() => vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS));
    await waitFor(() => expect(screen.getByTestId('status-badge')).toHaveTextContent('Scanning'));
    await act(() => vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS));
    await waitFor(() => expect(screen.getByTestId('status-badge')).toHaveTextContent('Ready'));
  });

  it('shows why a stored file was rejected by the malware scan and stops asking (FR-091)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const message = 'Malware was detected. The file was quarantined and will not be indexed.';
    vi.mocked(docs.uploadDocument).mockResolvedValueOnce(doc({ id: 'v', filename: 'virus.pdf', status: 'queued' }));
    vi.mocked(docs.getDocument)
      .mockResolvedValueOnce(doc({ id: 'v', filename: 'virus.pdf', status: 'scanning' }))
      .mockResolvedValue(doc({ id: 'v', filename: 'virus.pdf', status: 'rejected', error_message: message }));
    const { onUpdated, input } = renderPanel();
    await userEvent.upload(input, file('virus.pdf'));
    await userEvent.click(screen.getByRole('button', { name: /^upload document$/i }));
    expect(await screen.findByTestId('status-badge')).toHaveTextContent('Queued');

    await act(() => vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS));
    await waitFor(() => expect(screen.getByTestId('status-badge')).toHaveTextContent('Scanning'));
    await act(() => vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS));
    await waitFor(() => expect(within(rows()[0]).getByTestId('upload-row-error')).toHaveTextContent(message));

    expect(within(rows()[0]).getByTestId('upload-row-error')).toHaveTextContent(/security check failed/i);
    expect(within(rows()[0]).getByTestId('upload-row-stage')).toHaveTextContent('Rejected');
    expect(screen.getByRole('button', { name: 'Why was virus.pdf rejected?' })).toBeInTheDocument();
    expect(within(rows()[0]).queryByRole('button', { name: /retry/i })).not.toBeInTheDocument();
    expect(onUpdated).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'v', status: 'rejected' }));

    await act(() => vi.advanceTimersByTimeAsync(POLL_INTERVAL_MS * 3));
    expect(docs.getDocument).toHaveBeenCalledTimes(2);
  });

  it('retries processing for a stored file whose processing failed', async () => {
    vi.mocked(docs.uploadDocument).mockResolvedValueOnce(
      doc({ id: 'img', filename: 'scan.png', mime_type: 'image/png', status: 'failed', error_message: 'No readable text.' }),
    );
    vi.mocked(docs.retryDocument).mockResolvedValueOnce(doc({ id: 'img', filename: 'scan.png', status: 'queued' }));
    const { input } = renderPanel();
    await userEvent.upload(input, file('scan.png', 'image/png'));
    await userEvent.click(screen.getByRole('button', { name: /^upload document$/i }));

    expect(await screen.findByText(/could not process scan\.png/i)).toBeInTheDocument();
    expect(within(rows()[0]).getByTestId('upload-row-error')).toHaveTextContent('No readable text.');

    await userEvent.click(screen.getByRole('button', { name: 'Retry scan.png' }));
    expect(docs.retryDocument).toHaveBeenCalledWith('img');
    await waitFor(() => expect(within(rows()[0]).getByTestId('status-badge')).toHaveTextContent('Queued'));
    expect(within(rows()[0]).queryByTestId('upload-row-error')).not.toBeInTheDocument();
  });
});
