// FR-087 / AL-359: a list of files to upload. The batch is checked once (upload-check),
// then the files are sent one at a time. Every file keeps its own state (upload %, stage,
// reason), so one failed file never stops the others, and a failed file can be retried.
// Used once for the whole app by UploadManager (AL-365), so the list survives page changes.
import { useCallback, useEffect, useRef, useState } from 'react';
import { getErrorMessage, statusOf } from '../services/api';
import { UPLOAD_BATCH_MAX_FILES } from '../services/config';
import { getDocument, retryDocument, uploadCheck, uploadDocument } from '../services/documentService';
import { describeUploadError, precheck, rejectedByScan, type UploadRejection } from '../utils/uploadErrors';
import type { Document, DocumentVisibility, UploadCheckFileResult } from '../types';

export type UploadItemStatus =
  | 'ready' // chosen, not sent yet
  | 'waiting' // in the running batch, waiting for its turn
  | 'uploading'
  | 'queued' // stored, waiting for a processing slot
  | 'processing' // malware scan or processing running (the badge shows which)
  | 'indexed'
  | 'failed' // stored, but processing failed (see `error`)
  | 'rejected'; // refused by a check, or by the malware scan after it was stored (see `rejection`)

export interface UploadItem {
  id: string;
  file: File | null; // null for a document picked up again after a page refresh (AL-365)
  name: string;
  size: number;
  status: UploadItemStatus;
  progress: number;
  visibility: DocumentVisibility | null; // set when its batch starts
  doc: Document | null;
  rejection: UploadRejection | null;
  error: string | null;
}

export interface BatchResult {
  docs: Document[]; // stored documents (some may have failed processing)
  rejected: number; // files that were not stored
}

export const POLL_INTERVAL_MS = 3000;

const FOLLOWED: UploadItemStatus[] = ['queued', 'processing'];
const ACTIVE: UploadItemStatus[] = ['waiting', 'uploading'];

export function isFinished(item: UploadItem): boolean {
  return item.status === 'indexed' || item.status === 'failed' || item.status === 'rejected';
}

// The file is still being sent: closing the tab now would cancel the transfer.
export function isSending(item: UploadItem): boolean {
  return ACTIVE.includes(item.status);
}

// Stored on the server and still being scanned or processed.
export function isFollowed(item: UploadItem): boolean {
  return item.doc !== null && FOLLOWED.includes(item.status);
}

function fromDocument(doc: Document): Partial<UploadItem> {
  switch (doc.status) {
    case 'pending':
    case 'queued':
      return { doc, status: 'queued', error: null };
    case 'scanning': // FR-091: the worker scans the stored file for malware first
    case 'processing':
      return { doc, status: 'processing', error: null };
    case 'indexed':
      return { doc, status: 'indexed', error: null };
    case 'failed':
      return { doc, status: 'failed', error: doc.error_message ?? 'Processing failed.' };
    case 'rejected':
      return { doc, status: 'rejected', rejection: rejectedByScan(doc.error_message), error: null };
  }
}

function refusedByCheck(verdict: UploadCheckFileResult): UploadRejection {
  return {
    kind: 'other',
    title: 'Cannot upload this file',
    reason: verdict.reason ?? 'This file cannot be uploaded.',
    security: false,
    retryable: false,
  };
}

let lastId = 0;
function newItem(file: File, rejection: UploadRejection | null = null): UploadItem {
  lastId += 1;
  return {
    id: `upload-${lastId}`,
    file,
    name: file.name,
    size: file.size,
    status: rejection ? 'rejected' : 'ready',
    progress: 0,
    visibility: null,
    doc: null,
    rejection,
    error: null,
  };
}

function sameFile(a: File | null, b: File): boolean {
  return a !== null && a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;
}

// A stored document followed again without its file, e.g. after a page refresh (AL-365).
function itemFromDocument(doc: Document): UploadItem {
  lastId += 1;
  return {
    id: `upload-${lastId}`,
    file: null,
    name: doc.filename,
    size: doc.file_size,
    status: 'queued',
    progress: 100,
    visibility: doc.visibility,
    doc,
    rejection: null,
    error: null,
    ...fromDocument(doc),
  };
}

interface Options {
  // Called with every stored ('uploaded') or changed ('updated') document, to refresh the list.
  onDocument?: (doc: Document, change: 'uploaded' | 'updated') => void;
}

export function useUploadQueue({ onDocument }: Options = {}) {
  const [items, setItems] = useState<UploadItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  // The async upload loop and the poller read the latest values through refs.
  const itemsRef = useRef(items);
  const busyRef = useRef(false);
  const onDocumentRef = useRef(onDocument);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);
  useEffect(() => {
    onDocumentRef.current = onDocument;
  }, [onDocument]);

  const patch = useCallback((id: string, changes: Partial<UploadItem>) => {
    setItems((list) => list.map((item) => (item.id === id ? { ...item, ...changes } : item)));
  }, []);

  const add = useCallback((files: File[]) => {
    const current = itemsRef.current;
    const waiting = current.filter((item) => item.status === 'ready');
    let room = UPLOAD_BATCH_MAX_FILES - waiting.length;
    let skipped = 0;
    const added: UploadItem[] = [];
    for (const file of files) {
      if ([...waiting, ...added].some((item) => item.status === 'ready' && sameFile(item.file, file))) continue;
      const problem = precheck(file);
      if (problem) {
        added.push(newItem(file, problem));
        continue;
      }
      if (room <= 0) {
        skipped += 1;
        continue;
      }
      room -= 1;
      added.push(newItem(file));
    }
    if (added.length) setItems((list) => [...list, ...added]);
    setNotice(
      skipped
        ? `You can upload up to ${UPLOAD_BATCH_MAX_FILES} files at a time. ${skipped} file${skipped === 1 ? ' was' : 's were'} not added.`
        : null,
    );
  }, []);

  const remove = useCallback((id: string) => {
    setItems((list) => list.filter((item) => item.id !== id || ACTIVE.includes(item.status)));
  }, []);

  const clearFinished = useCallback(() => {
    setItems((list) => list.filter((item) => !isFinished(item)));
  }, []);

  const clearReady = useCallback(() => {
    setItems((list) => list.filter((item) => item.status !== 'ready'));
  }, []);

  // Sends one file; resolves with the stored document, or null when it was refused.
  const send = useCallback(
    async (
      item: UploadItem,
      visibility: DocumentVisibility,
      collectionId?: string | null,
    ): Promise<Document | null> => {
      if (!item.file) return null;
      patch(item.id, { status: 'uploading', progress: 0, visibility, rejection: null, error: null });
      try {
        const doc = collectionId
          ? await uploadDocument(
              item.file,
              visibility,
              (percent) => patch(item.id, { progress: percent }),
              collectionId,
            )
          : await uploadDocument(
              item.file,
              visibility,
              (percent) => patch(item.id, { progress: percent }),
            );
        patch(item.id, { ...fromDocument(doc), progress: 100 });
        onDocumentRef.current?.(doc, 'uploaded');
        return doc;
      } catch (error) {
        patch(item.id, { status: 'rejected', rejection: describeUploadError(error) });
        return null;
      }
    },
    [patch],
  );

  const start = useCallback(
    async (visibility: DocumentVisibility, collectionId?: string | null): Promise<BatchResult | null> => {
      const batch = itemsRef.current.filter((item) => item.status === 'ready');
      if (busyRef.current || !batch.length) return null;
      busyRef.current = true;
      setBusy(true);
      setNotice(null);
      const ids = new Set(batch.map((item) => item.id));
      const markAll = (status: UploadItemStatus) =>
        setItems((list) => list.map((item) => (ids.has(item.id) ? { ...item, status, visibility } : item)));
      markAll('waiting');

      try {
        // One check for the whole batch before anything is sent (AL-357).
        let verdicts: UploadCheckFileResult[] = [];
        try {
          const check = await uploadCheck(batch.map((item) => ({ name: item.name, size: item.size })));
          verdicts = check?.files ?? [];
        } catch (error) {
          // Too many files, not enough storage or over the rate limit: send nothing.
          setNotice(describeUploadError(error).reason);
          markAll('ready');
          return null;
        }

        const result: BatchResult = { docs: [], rejected: 0 };
        for (const [index, item] of batch.entries()) {
          const verdict = verdicts[index];
          if (verdict && !verdict.ok) {
            patch(item.id, { status: 'rejected', rejection: refusedByCheck(verdict) });
            result.rejected += 1;
            continue;
          }
          const doc = await send(item, visibility, visibility === 'private' ? collectionId : null);
          if (doc) result.docs.push(doc);
          else result.rejected += 1;
        }
        return result;
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [patch, send],
  );

  // Retry one file: send it again when the upload was refused for a passing reason,
  // or queue processing again when it was stored but processing failed.
  const retry = useCallback(
    async (id: string): Promise<void> => {
      const item = itemsRef.current.find((candidate) => candidate.id === id);
      if (!item || busyRef.current) return;
      busyRef.current = true;
      setBusy(true);
      try {
        if (item.status === 'rejected' && item.rejection?.retryable && item.file) {
          await send(item, item.visibility ?? 'private');
        } else if (item.status === 'failed' && item.doc) {
          try {
            const doc = await retryDocument(item.doc.id);
            patch(item.id, fromDocument(doc));
            onDocumentRef.current?.(doc, 'updated');
          } catch (error) {
            patch(item.id, { error: getErrorMessage(error, 'Could not retry processing.') });
          }
        }
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [patch, send],
  );

  // Show stored documents again, e.g. the ones still processing before a page refresh.
  const resume = useCallback((docs: Document[]) => {
    setItems((list) => {
      const known = new Set(list.map((item) => item.doc?.id));
      const added = docs.filter((doc) => !known.has(doc.id)).map(itemFromDocument);
      return added.length ? [...list, ...added] : list;
    });
  }, []);

  // Follow stored files until processing has finished.
  const followKey = items
    .filter(isFollowed)
    .map((item) => `${item.id}:${item.doc!.id}`)
    .join(',');
  useEffect(() => {
    if (!followKey) return;
    const timer = setInterval(() => {
      for (const item of itemsRef.current) {
        if (!item.doc || !isFollowed(item)) continue;
        const before = item.doc.status;
        getDocument(item.doc.id)
          .then((doc) => {
            if (!doc) return;
            patch(item.id, fromDocument(doc));
            if (doc.status !== before) onDocumentRef.current?.(doc, 'updated');
          })
          .catch((error) => {
            if (statusOf(error) === 404) patch(item.id, { status: 'failed', error: 'This document no longer exists.' });
          });
      }
    }, POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [followKey, patch]);

  return { items, busy, notice, add, remove, clearFinished, clearReady, start, retry, resume };
}

export type UploadQueue = ReturnType<typeof useUploadQueue>;
