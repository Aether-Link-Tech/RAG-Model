import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useLocation, useNavigate, useOutletContext, useSearchParams } from 'react-router-dom';
import {
  ArrowRight,
  ArrowUp,
  BookOpen,
  Check,
  Copy,
  Globe,
  Lock,
  PanelLeft,
  Paperclip,
  RotateCcw,
  Square,
} from 'lucide-react';
import EvidenceInspector from '../components/EvidenceInspector';
import Modal from '../components/Modal';
import SourcesPanel from '../components/SourcesPanel';
import { CHAT_ATTACHMENT_ACCEPT, prepareChatAttachment } from '../services/chatAttachment';
import { getErrorMessage } from '../services/api';
import type { WorkspaceContextValue } from '../layouts/AppLayout';
import { ask, ChatError, getConversation } from '../services/chatService';
import { getDocument, isViewableDocument, listDocuments, uploadDocument } from '../services/documentService';
import type { ChatAnswer, ChatSource, ConversationMessage, Document } from '../types';

const QUESTION_MAX = 4000;

interface ChatAttachment {
  filename: string;
  phase: 'uploading' | 'processing' | 'ready' | 'error';
  progress: number;
  documentId?: string;
  message?: string;
}

interface Turn {
  id: string;
  question: string;
  text: string;
  answer: ChatAnswer | null;
  error: string | null;
  pending: boolean;
  createdAt: string;
  elapsedSeconds?: number;
}

function renderWithCitations(
  text: string,
  sources: ChatSource[],
  onSelect: (source: ChatSource) => void,
): ReactNode {
  const byMarker = new Map(sources.map((s) => [s.marker, s]));
  const parts = text.split(/(\[\d+\])/g);
  return parts.map((part, i) => {
    const match = /^\[(\d+)\]$/.exec(part);
    if (!match) return <Fragment key={i}>{part}</Fragment>;
    const source = byMarker.get(Number(match[1]));
    if (!source) return <Fragment key={i}>{part}</Fragment>;
    return (
      <button
        key={i}
        type="button"
        className="ws-cite-chip"
        title={`${source.document_name}${source.page ? ` · p.${source.page}` : ''}`}
        onClick={() => onSelect(source)}
      >
        {match[1]}
      </button>
    );
  });
}

function mapMessagesToTurns(messages: ConversationMessage[]): Turn[] {
  const turns: Turn[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (msg.role !== 'user') continue;
    const next = messages[i + 1];
    const reply = next && next.role === 'assistant' ? next : null;
    if (reply) i += 1;
    turns.push({
      id: msg.id,
      question: msg.content,
      text: reply?.content ?? '',
      answer: reply
        ? {
            conversation_id: msg.conversation_id,
            message_id: reply.id,
            answer: reply.content,
            sources: reply.sources ?? [],
            insufficient: reply.insufficient,
            uncertain: reply.uncertain,
            uncertain_reason: reply.uncertain_reason,
            claims: reply.claims ?? [],
            removed_claims: reply.removed_claims ?? 0,
            injection_detected: reply.injection_detected,
            comparison: reply.comparison,
          }
        : null,
      error: null,
      pending: false,
      createdAt: msg.created_at,
    });
  }
  return turns;
}

export default function ChatPage() {
  const outlet = useOutletContext<WorkspaceContextValue | null>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();

  const conversationParam = searchParams.get('c');
  const newParam = searchParams.get('new');

  const [conversationId, setConversationId] = useState<string | null>(conversationParam);
  const [title, setTitle] = useState('New chat');
  const [turns, setTurns] = useState<Turn[]>([]);
  const [loadingThread, setLoadingThread] = useState(false);

  const [docs, setDocs] = useState<Document[]>([]);
  const [input, setInput] = useState('');
  const [includePrivate, setIncludePrivate] = useState(true);
  const [includePublic, setIncludePublic] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [inspectorSource, setInspectorSource] = useState<ChatSource | null>(null);
  const [fallbackInspectorDoc, setFallbackInspectorDoc] = useState<Document | null>(null);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  // Turn whose sources the pop-up shows; null means the latest answer with sources.
  const [sourcesTurnId, setSourcesTurnId] = useState<string | null>(null);
  const [attachment, setAttachment] = useState<ChatAttachment | null>(null);
  const attachmentInputRef = useRef<HTMLInputElement>(null);
  const attachmentSequence = useRef(0);

  const abortRef = useRef<AbortController | null>(null);
  const streamEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    listDocuments()
      .then(setDocs)
      .catch(() => setDocs([]));
  }, []);

  useEffect(() => () => { attachmentSequence.current += 1; }, []);

  const processingAttachmentId = attachment?.phase === 'processing' ? attachment.documentId : undefined;
  useEffect(() => {
    if (!processingAttachmentId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const doc = await getDocument(processingAttachmentId);
        if (!active) return;
        setDocs((list) => [doc, ...list.filter((item) => item.id !== doc.id)]);
        if (doc.status === 'indexed') {
          setIncludePrivate(true);
          setAttachment((current) => current && ({ ...current, phase: 'ready', progress: 100 }));
        } else if (doc.status === 'failed' || doc.status === 'rejected') {
          // A rejected file (malware found, FR-091) never changes again: stop polling.
          const fallback = doc.status === 'rejected' ? 'This file was blocked by the security scan.' : 'Document processing failed.';
          setAttachment((current) => current && ({ ...current, phase: 'error', message: doc.error_message || fallback }));
        } else {
          timer = setTimeout(() => void poll(), 3000);
        }
      } catch (error) {
        if (active) setAttachment((current) => current && ({ ...current, phase: 'error', message: getErrorMessage(error, 'Could not check document progress.') }));
      }
    };
    timer = setTimeout(() => void poll(), 3000);
    return () => { active = false; clearTimeout(timer); };
  }, [processingAttachmentId]);

  async function attachDocument(file: File) {
    const sequence = ++attachmentSequence.current;
    setAttachment({ filename: file.name, phase: 'uploading', progress: 0 });
    try {
      const prepared = await prepareChatAttachment(file);
      if (sequence !== attachmentSequence.current) return;
      const doc = await uploadDocument(prepared, 'private', (progress) => {
        if (sequence === attachmentSequence.current) setAttachment((current) => current && ({ ...current, progress }));
      });
      if (sequence !== attachmentSequence.current) return;
      setDocs((list) => [doc, ...list.filter((item) => item.id !== doc.id)]);
      if (doc.status === 'indexed') setIncludePrivate(true);
      setAttachment({
        filename: file.name, documentId: doc.id, progress: 100,
        phase: doc.status === 'indexed' ? 'ready' : doc.status === 'failed' ? 'error' : 'processing',
        message: doc.status === 'failed' ? doc.error_message || 'Document processing failed.' : undefined,
      });
      void outlet?.refreshSidebar();
    } catch (error) {
      if (sequence === attachmentSequence.current) {
        setAttachment({ filename: file.name, phase: 'error', progress: 0, message: getErrorMessage(error, 'Upload failed. Please try again.') });
      }
    }
  }

  const matchedInspectorDoc = useMemo(
    () => (inspectorSource ? docs.find((d) => d.id === inspectorSource.document_id) ?? null : null),
    [docs, inspectorSource],
  );

  useEffect(() => {
    if (!inspectorSource || matchedInspectorDoc) {
      setFallbackInspectorDoc(null);
      return;
    }
    let cancelled = false;
    getDocument(inspectorSource.document_id)
      .then((fetched) => {
        if (!cancelled) setFallbackInspectorDoc(fetched);
      })
      .catch(() => {
        if (!cancelled) setFallbackInspectorDoc(null);
      });
    return () => {
      cancelled = true;
    };
  }, [inspectorSource, matchedInspectorDoc]);

  const inspectorDoc = matchedInspectorDoc ?? fallbackInspectorDoc;
  const canOpenInspectorDoc = Boolean(
    inspectorDoc && inspectorDoc.is_owner && isViewableDocument(inspectorDoc),
  );

  useEffect(() => {
    if (newParam && !conversationParam) {
      abortRef.current?.abort();
      setConversationId(null);
      setTitle('New chat');
      setTurns([]);
      return;
    }
    if (!conversationParam) {
      setConversationId(null);
      setTitle('New chat');
      setTurns([]);
      return;
    }
    if (conversationParam === conversationId && turns.length > 0) {
      return;
    }
    let cancelled = false;
    setLoadingThread(true);
    getConversation(conversationParam)
      .then((detail) => {
        if (cancelled) return;
        setConversationId(detail.id);
        setTitle(detail.title);
        setTurns(mapMessagesToTurns(detail.messages));
      })
      .catch(() => {
        if (!cancelled) setTurns([]);
      })
      .finally(() => {
        if (!cancelled) setLoadingThread(false);
      });
    return () => {
      cancelled = true;
    };
  }, [conversationParam, newParam]);

  useEffect(() => {
    streamEndRef.current?.scrollIntoView?.({ behavior: 'smooth' });
  }, [turns.length]);

  const indexedDocs = useMemo(() => docs.filter((d) => d.status === 'indexed'), [docs]);
  const latestSourceTurn = useMemo(() => {
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      if (turns[i].answer?.sources?.length) return turns[i];
    }
    return null;
  }, [turns]);
  const latestSources = latestSourceTurn?.answer?.sources ?? [];
  const sourcesTurn =
    turns.find((t) => t.id === sourcesTurnId && t.answer?.sources?.length) ?? latestSourceTurn;

  const sendQuestion = useCallback(
    async (rawQuestion: string) => {
      const question = rawQuestion.trim();
      if (!question || (!includePrivate && !includePublic)) return;
      if (turns.some((t) => t.pending)) return;

      const turnId = crypto.randomUUID();
      const startedAt = Date.now();
      setInput('');
      setTurns((prev) => [
        ...prev,
        {
          id: turnId,
          question,
          text: '',
          answer: null,
          error: null,
          pending: true,
          createdAt: new Date().toISOString(),
        },
      ]);

      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const answer = await ask(
          {
            question,
            conversation_id: conversationId ?? undefined,
            include_private: includePrivate,
            include_public: includePublic,
          },
          {
            signal: controller.signal,
            onToken: (chunk) => {
              setTurns((prev) =>
                prev.map((t) => (t.id === turnId ? { ...t, text: t.text + chunk } : t)),
              );
            },
          },
        );
        const elapsedSeconds = Math.max(0.1, (Date.now() - startedAt) / 1000);
        setTurns((prev) =>
          prev.map((t) =>
            t.id === turnId
              ? { ...t, text: answer.answer, answer, pending: false, elapsedSeconds }
              : t,
          ),
        );
        if (!conversationId && answer.conversation_id) {
          setConversationId(answer.conversation_id);
          setTitle(question.slice(0, 60));
          navigate(`/chat?c=${answer.conversation_id}`, { replace: true });
        }
        void outlet?.refreshSidebar();
      } catch (err) {
        const message =
          err instanceof ChatError
            ? err.message
            : err instanceof DOMException && err.name === 'AbortError'
              ? 'Generation stopped.'
              : 'Could not get an answer right now.';
        setTurns((prev) =>
          prev.map((t) => (t.id === turnId ? { ...t, error: message, pending: false } : t)),
        );
      } finally {
        abortRef.current = null;
      }
    },
    [conversationId, includePrivate, includePublic, navigate, outlet, turns],
  );

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendQuestion(input);
    }
  }

  function handleCopy(id: string, text: string) {
    void navigator.clipboard?.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1500);
  }

  const isStreaming = turns.some((t) => t.pending);

  return (
    <div className="ws-chat">
      {/* Top Bar */}
      <header className="ws-topbar">
        <div className="ws-topbar__left">
          <button
            type="button"
            className="ws-icon-btn ws-mobile-only"
            aria-label="Open sidebar"
            onClick={() => outlet?.openMobileSidebar()}
          >
            <PanelLeft size={16} />
          </button>
          <span className="ws-topbar__title">{title}</span>
        </div>
        <div className="ws-topbar__actions">
          {latestSources.length > 0 && (
            <button
              type="button"
              className="ws-pill-btn"
              onClick={() => { setSourcesTurnId(null); setSourcesOpen((v) => !v); }}
            >
              <BookOpen size={14} />
              <span>Sources ({latestSources.length})</span>
            </button>
          )}
        </div>
      </header>

      {/* Main Message Stream */}
      <div className="ws-chat__stream">
        <div className="ws-chat__col">
          {loadingThread ? (
            <div className="ws-empty">
              <div className="ws-empty__sub">Loading conversation...</div>
            </div>
          ) : turns.length === 0 ? (
            <div className="ws-empty">
              <h1 className="ws-empty__title">Ask your knowledge base</h1>
              <p className="ws-empty__sub">
                {indexedDocs.length > 0
                  ? `${indexedDocs.length} indexed document${indexedDocs.length === 1 ? '' : 's'} ready for grounded Q&A with inline citations.`
                  : 'Upload a PDF, DOCX, TXT, or image to start asking grounded questions.'}
              </p>
              {indexedDocs.length > 0 && (
                <div className="ws-pills" style={{ justifyContent: 'center', marginTop: 8 }}>
                  {indexedDocs.slice(0, 3).map((doc) => (
                    <button
                      key={doc.id}
                      type="button"
                      className="ws-pill-btn"
                      onClick={() => void sendQuestion(`Summarize the key points in ${doc.filename}`)}
                    >
                      <span>Summarize {doc.filename}</span>
                      <ArrowRight size={13} />
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            turns.map((turn, idx) => {
              const ans = turn.answer;
              const supportedCount = ans?.claims?.filter((c) => c.supported).length ?? 0;
              const totalClaims = ans?.claims?.length ?? 0;
              const isLast = idx === turns.length - 1;

              return (
                <Fragment key={turn.id}>
                  {/* User Pill */}
                  <div className="ws-turn-user">
                    <div className="ws-user-pill">{turn.question}</div>
                    <span className="ws-turn-time">
                      {new Date(turn.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>

                  {/* Assistant Card */}
                  <div>
                    <div className="ws-card">
                      <div className="ws-card__head">
                        <div className="ws-card__identity">
                          <span>Aether Link</span>
                          <span className="ws-card__model">· Grounded RAG</span>
                        </div>
                        <div className="ws-card__meta">
                          {turn.pending
                            ? 'Thinking...'
                            : turn.elapsedSeconds
                              ? `${turn.elapsedSeconds.toFixed(1)}s`
                              : ans?.sources?.length
                                ? `${ans.sources.length} source${ans.sources.length === 1 ? '' : 's'}`
                                : ''}
                        </div>
                      </div>

                      <div className="ws-card__body">
                        {turn.error ? (
                          <span style={{ color: 'var(--ws-red)' }}>{turn.error}</span>
                        ) : turn.text ? (
                          renderWithCitations(turn.text, ans?.sources ?? [], setInspectorSource)
                        ) : (
                          <span style={{ color: 'var(--ws-muted)' }}>Searching documents...</span>
                        )}
                      </div>

                      {ans && (ans.sources.length > 0 || totalClaims > 0 || ans.insufficient || ans.uncertain) && (
                        <div className="ws-card__metrics">
                          <div>
                            <div className="ws-metric__label">Sources</div>
                            <div className="ws-metric__val">{ans.sources.length}</div>
                          </div>
                          <div>
                            <div className="ws-metric__label">Claims verified</div>
                            <div
                              className={`ws-metric__val${
                                totalClaims > 0 && supportedCount < totalClaims ? ' ws-metric__val--warn' : ''
                              }`}
                            >
                              {totalClaims > 0 ? `${supportedCount} of ${totalClaims}` : '—'}
                            </div>
                          </div>
                          <div>
                            <div className="ws-metric__label">Confidence</div>
                            <div
                              className={`ws-metric__val${
                                ans.insufficient
                                  ? ' ws-metric__val--danger'
                                  : ans.uncertain
                                    ? ' ws-metric__val--warn'
                                    : ' ws-metric__val--ok'
                              }`}
                            >
                              {ans.insufficient ? 'Insufficient' : ans.uncertain ? 'Uncertain' : 'Verified'}
                            </div>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Action Row */}
                    {!turn.pending && (turn.text || turn.error) && (
                      <div className="ws-card__actions">
                        {turn.text && (
                          <button
                            type="button"
                            className="ws-icon-btn"
                            title="Copy answer"
                            onClick={() => handleCopy(turn.id, turn.text)}
                          >
                            {copiedId === turn.id ? <Check size={14} /> : <Copy size={14} />}
                          </button>
                        )}
                        <button
                          type="button"
                          className="ws-icon-btn"
                          title="Retry question"
                          onClick={() => void sendQuestion(turn.question)}
                        >
                          <RotateCcw size={14} />
                        </button>
                        {ans && ans.sources.length > 0 && (
                          <button
                            type="button"
                            className="ws-icon-btn"
                            title="Inspect sources"
                            onClick={() => { setSourcesTurnId(turn.id); setSourcesOpen(true); }}
                          >
                            <BookOpen size={14} />
                          </button>
                        )}
                      </div>
                    )}

                    {/* Follow-up Suggestion Pills */}
                    {isLast && !turn.pending && ans && (
                      <div className="ws-pills" style={{ marginTop: 10 }}>
                        {ans.sources.length > 0 && (
                          <button type="button" className="ws-pill-btn" onClick={() => { setSourcesTurnId(turn.id); setSourcesOpen(true); }}>
                            <span>Show sources</span>
                            <ArrowRight size={13} />
                          </button>
                        )}
                        {indexedDocs.length >= 2 && (
                          <button
                            type="button"
                            className="ws-pill-btn"
                            onClick={() => void sendQuestion(`Compare how ${indexedDocs[0].filename} and ${indexedDocs[1].filename} cover this.`)}
                          >
                            <span>Compare documents</span>
                            <ArrowRight size={13} />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </Fragment>
              );
            })
          )}
          <div ref={streamEndRef} />
        </div>
      </div>

      {/* Bottom Composer */}
      <div className="ws-composer-wrap">
        <div className="ws-composer">
          <div className="ws-composer__chips">
            <button
              type="button"
              className={`ws-scope-chip${includePrivate ? ' ws-scope-chip--on' : ''}`}
              onClick={() => setIncludePrivate((v) => !v)}
              aria-pressed={includePrivate}
            >
              <Lock size={12} />
              <span>Private Docs</span>
            </button>
            <button
              type="button"
              className={`ws-scope-chip${includePublic ? ' ws-scope-chip--on' : ''}`}
              onClick={() => setIncludePublic((v) => !v)}
              aria-pressed={includePublic}
            >
              <Globe size={12} />
              <span>Public Knowledge</span>
            </button>
          </div>

          <textarea
            className="ws-composer__input"
            rows={2}
            maxLength={QUESTION_MAX}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Ask anything about your documents"
            aria-label="Ask anything about your documents"
          />

          <div className="ws-composer__bar">
            <div className="ws-composer__left">
              <input ref={attachmentInputRef} type="file" accept={CHAT_ATTACHMENT_ACCEPT} hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (file) void attachDocument(file);
                }} />
              <button type="button" className="ws-icon-btn" title="Attach private document"
                aria-label="Attach document"
                disabled={attachment?.phase === 'uploading' || attachment?.phase === 'processing'}
                onClick={() => attachmentInputRef.current?.click()}>
                <Paperclip size={16} />
              </button>
              <span>
                {includePrivate && includePublic
                  ? 'Private + Public'
                  : includePrivate
                    ? 'Private only'
                    : includePublic
                      ? 'Public only'
                      : 'Select a scope'}
              </span>
            </div>
            <div className="ws-composer__right">
              <span style={{ fontSize: 11, color: 'var(--ws-muted)' }}>Enter</span>
              {isStreaming ? (
                <button
                  type="button"
                  className="ws-send-btn"
                  aria-label="Stop generating"
                  onClick={() => abortRef.current?.abort()}
                >
                  <Square size={12} />
                </button>
              ) : (
                <button
                  type="button"
                  className="ws-send-btn"
                  aria-label="Send message"
                  disabled={!input.trim() || (!includePrivate && !includePublic)}
                  onClick={() => void sendQuestion(input)}
                >
                  <ArrowUp size={15} />
                </button>
              )}
            </div>
          </div>
          {attachment && (
            <div className={`ws-attachment ws-attachment--${attachment.phase}`} role={attachment.phase === 'error' ? 'alert' : 'status'}>
              <Paperclip size={15} aria-hidden="true" />
              <div className="ws-attachment__details">
                <strong>{attachment.filename}</strong>
                <span>
                  {attachment.phase === 'uploading' && `Uploading ${attachment.progress}%`}
                  {attachment.phase === 'processing' && 'Processing document…'}
                  {attachment.phase === 'ready' && 'Ready to ask about in My private files.'}
                  {attachment.phase === 'error' && attachment.message}
                </span>
                {attachment.phase === 'uploading' && (
                  <progress value={attachment.progress} max={100} aria-label="Upload progress" />
                )}
              </div>
              {(attachment.phase === 'ready' || attachment.phase === 'error') && (
                <button type="button" className="ws-icon-btn" aria-label="Dismiss attachment status" onClick={() => setAttachment(null)}>×</button>
              )}
            </div>
          )}
        </div>
        <div className="ws-disclaimer">
          Aether Link answers from your indexed documents. Check citations before you ship.
        </div>
      </div>

      {/* Sources Drawer */}
      <Modal open={sourcesOpen} onClose={() => setSourcesOpen(false)} title="Cited Sources">
        <SourcesPanel
          turnId={sourcesTurn?.id ?? null}
          question={sourcesTurn?.question ?? null}
          sources={sourcesTurn?.answer?.sources ?? []}
          insufficient={false}
          pending={false}
          highlightedMarker={inspectorSource?.marker ?? null}
        />
      </Modal>

      {inspectorSource && (
        <EvidenceInspector
          source={inspectorSource}
          onClose={() => setInspectorSource(null)}
          canOpenViewer={canOpenInspectorDoc}
          onOpenViewer={(src) => {
            const pageQuery = src.page != null && src.page >= 1 ? `?page=${src.page}` : '';
            setInspectorSource(null);
            navigate(`/documents/${encodeURIComponent(src.document_id)}/view${pageQuery}`, {
              state: { returnTo: `${location.pathname}${location.search}` },
            });
          }}
        />
      )}

    </div>
  );
}
