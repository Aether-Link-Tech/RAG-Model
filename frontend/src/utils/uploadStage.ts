// What an upload list row says about a file (AL-359), shared by UploadPanel and UploadTray.
import type { UploadItem } from '../hooks/useUploadQueue';

export function stageText(item: UploadItem): string {
  switch (item.status) {
    case 'ready':
      return 'Ready to upload';
    case 'waiting':
      return 'Waiting…';
    case 'uploading':
      return item.progress < 100 ? `Uploading… ${item.progress}%` : 'Saving…';
    case 'queued':
    case 'processing':
    case 'indexed':
    case 'failed':
      return 'Uploaded'; // the status badge shows the processing stage
    case 'rejected':
      return item.doc ? 'Rejected' : 'Not uploaded'; // with a doc: the malware scan rejected it
  }
}

// The reason shown under a file that was refused or failed.
export function problemText(item: UploadItem): string | null {
  if (item.status === 'rejected' && item.rejection) return `${item.rejection.title}: ${item.rejection.reason}`;
  if (item.status === 'failed' && item.error) return item.error;
  return null;
}
