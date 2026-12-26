// AL-365 (FR-088): one upload manager for the whole signed-in app. The upload list lives here,
// above the pages, so files keep uploading and keep their progress when the user switches
// pages. The Documents panel and the chat upload window show this list; on every other page
// UploadTray shows it in a corner.
//
// While a file is still being sent, closing or refreshing the tab asks for confirmation (the
// browser would cancel the transfer). Documents still being scanned or processed are followed
// again after a refresh: only their ids are kept, per user, in sessionStorage (cleared when
// the tab closes), and the server decides again whether the user may see them.
import { useNavigate } from 'react-router-dom';
import { documentPath } from '../utils/documentPath';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useToast } from './Toast';
import { getDocument } from '../services/documentService';
import { isFollowed, isSending, useUploadQueue, type BatchResult, type UploadQueue } from '../hooks/useUploadQueue';
import type { Document, DocumentVisibility } from '../types';

type DocumentListener = (doc: Document, change: 'uploaded' | 'updated') => void;

export interface UploadManager extends UploadQueue {
  visibility: DocumentVisibility; // for the next batch; shared so it survives page changes
  setVisibility: (visibility: DocumentVisibility) => void;
  upload: (collectionId?: string | null) => Promise<BatchResult | null>; // send the chosen files, then announce the result
  subscribe: (listener: DocumentListener) => () => void; // stored or changed documents
  panelOpen: boolean; // an upload panel shows the list, so the tray stays hidden
  showPanel: () => () => void; // called by a mounted upload panel; returns its cleanup
}

const UploadManagerContext = createContext<UploadManager | null>(null);

export function followedStorageKey(userId: string): string {
  return `uploads:followed:${userId}`;
}

function readFollowed(userId: string | null): string[] {
  if (!userId) return [];
  return (sessionStorage.getItem(followedStorageKey(userId)) ?? '').split(',').filter(Boolean);
}

export function UploadManagerProvider({ userId, children }: { userId: string | null; children: ReactNode }) {
  const toast = useToast();
  const navigate = useNavigate();
  const listeners = useRef(new Set<DocumentListener>());
  const queue = useUploadQueue({
    onDocument: (doc, change) => listeners.current.forEach((listener) => listener(doc, change)),
  });
  const [visibility, setVisibility] = useState<DocumentVisibility>('private');
  const [panels, setPanels] = useState(0);

  const subscribe = useCallback((listener: DocumentListener) => {
    listeners.current.add(listener);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);

  const showPanel = useCallback(() => {
    setPanels((count) => count + 1);
    return () => setPanels((count) => count - 1);
  }, []);

  const { start, resume } = queue;
  const upload = useCallback(async (collectionId?: string | null) => {
    const result = await start(visibility, collectionId);
    if (result) {
      // Said here, not in the panel, so the result is shown on whatever page the user is on.
      const { docs, rejected } = result;
      const total = docs.length + rejected;
      const failed = docs.filter((doc) => doc.status === 'failed');
      if (total === 1 && docs.length === 1) {
        const doc = docs[0];
        const open = () => navigate(documentPath(doc));
        if (doc.status === 'failed') {
          // e.g. an image without enough readable text (FR-084): say why, don't claim success.
          toast.error(`Could not process ${doc.filename}`, doc.error_message ?? 'Processing failed.', open);
        } else {
          toast.success('Uploaded', `${doc.filename} is ${doc.status === 'indexed' ? 'ready' : 'being processed'}.`, open);
        }
      } else if (!rejected && !failed.length) {
        toast.success('Uploaded', `${docs.length} files were uploaded.`);
      } else if (total > 1) {
        toast.error(`${rejected + failed.length} of ${total} files had a problem`, 'The upload list shows the reason for each file.');
      }
      setVisibility('private');
    }
    return result;
  }, [start, visibility, toast, navigate]);

  // Closing or refreshing the tab would cancel a file that is still being sent.
  const sending = queue.items.some(isSending);
  useEffect(() => {
    if (!sending) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = ''; // older browsers need it to show the prompt
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [sending]);

  // Follow again the documents that were still processing when the page was refreshed.
  const [restored] = useState(() => readFollowed(userId));
  useEffect(() => {
    if (!restored.length) return;
    let active = true;
    void Promise.allSettled(restored.map((id) => getDocument(id))).then((results) => {
      if (!active) return;
      // A document that is gone, or no longer the user's to see, is simply not shown.
      const docs = results.flatMap((result) => (result.status === 'fulfilled' && result.value ? [result.value] : []));
      if (docs.length) resume(docs);
    });
    return () => {
      active = false;
    };
  }, [restored, resume]);

  const followed = queue.items
    .filter(isFollowed)
    .map((item) => item.doc!.id)
    .join(',');
  useEffect(() => {
    if (!userId) return;
    const key = followedStorageKey(userId);
    if (followed) sessionStorage.setItem(key, followed);
    else sessionStorage.removeItem(key);
  }, [userId, followed]);

  const value = useMemo<UploadManager>(
    () => ({ ...queue, visibility, setVisibility, upload, subscribe, panelOpen: panels > 0, showPanel }),
    [queue, visibility, upload, subscribe, panels, showPanel],
  );
  return <UploadManagerContext.Provider value={value}>{children}</UploadManagerContext.Provider>;
}

export function useUploadManager(): UploadManager {
  const manager = useContext(UploadManagerContext);
  if (!manager) throw new Error('useUploadManager must be used inside <UploadManagerProvider>');
  return manager;
}
