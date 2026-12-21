import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import DocumentViewer from '../components/DocumentViewer';
import {
  fetchDocumentContent,
  getDocument,
  isViewableDocument,
} from '../services/documentService';
import { getErrorMessage, statusOf } from '../services/api';
import type { Document } from '../types';

interface ViewerLocationState {
  returnTo?: string;
}

function parsePageParam(raw: string | null): number {
  if (!raw) return 1;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : 1;
}

export default function DocumentViewerPage() {
  const { documentId } = useParams<{ documentId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const locationState = (location.state as ViewerLocationState | null) ?? null;

  const initialPage = parsePageParam(searchParams.get('page'));

  const [doc, setDoc] = useState<Document | null>(null);
  const [data, setData] = useState<ArrayBuffer | null>(null);
  const [mimeType, setMimeType] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorStatus, setErrorStatus] = useState<number | undefined>(undefined);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    if (!documentId) {
      setError('Document not found.');
      setErrorStatus(404);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    let cancelled = false;

    async function load() {
      setLoading(true);
      setError(null);
      setErrorStatus(undefined);
      setData(null);

      try {
        const meta = await getDocument(documentId!);
        if (cancelled) return;
        setDoc(meta);

        if (!meta.is_owner) {
          setError('Document not found or you do not have permission to view the original file.');
          setErrorStatus(404);
          setLoading(false);
          return;
        }

        if (!isViewableDocument(meta)) {
          setError('Inline viewing is currently supported only for PDF and TXT files.');
          setErrorStatus(415);
          setLoading(false);
          return;
        }

        const payload = await fetchDocumentContent(documentId!, controller.signal);
        if (cancelled) return;
        setData(payload.data);
        setMimeType(payload.mimeType);
      } catch (err) {
        if (cancelled || axios.isCancel(err)) return;
        const code = statusOf(err);
        setErrorStatus(code);
        if (code === 404) {
          setError('Document not found or you do not have permission to view it.');
        } else if (code === 415) {
          setError('Inline viewing is currently supported only for PDF and TXT files.');
        } else {
          setError(getErrorMessage(err, 'Could not load the document.'));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    void load();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [documentId, reloadNonce]);

  const handleBack = useCallback(() => {
    if (locationState?.returnTo) {
      navigate(locationState.returnTo);
      return;
    }
    navigate('/documents');
  }, [locationState?.returnTo, navigate]);

  const handlePageChange = useCallback(
    (nextPage: number) => {
      const currentParam = searchParams.get('page');
      if (String(nextPage) === currentParam) return;
      const updated = new URLSearchParams(searchParams);
      updated.set('page', String(nextPage));
      setSearchParams(updated, { replace: true });
    },
    [searchParams, setSearchParams],
  );

  return (
    <DocumentViewer
      doc={doc}
      data={data}
      mimeType={mimeType}
      loading={loading}
      error={error}
      errorStatus={errorStatus}
      initialPage={initialPage}
      onBack={handleBack}
      onRetry={() => setReloadNonce((n) => n + 1)}
      onPageChange={handlePageChange}
    />
  );
}
