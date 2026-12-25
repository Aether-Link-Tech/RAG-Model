import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useLocation, useNavigate, useOutletContext, useSearchParams } from 'react-router-dom';
import {
  ArrowRight,
  BookOpen,
  Check,
  Copy,
  FileText,
  Globe,
  Lock,
  PanelLeft,
  Plus,
  RotateCcw,
  Snowflake,
} from 'lucide-react';
import { AICitation } from '../components/AICitation';
import ChatMenu from '../components/ChatMenu';
import ChatWelcome from '../components/ChatWelcome';
import ThemeToggle from '../components/ThemeToggle';
import { useChatOrganizer } from '../hooks/useChatOrganizer';
import EvidenceInspector from '../components/EvidenceInspector';
import { Markdown } from '../components/Markdown';
import {
  Message,
  MessageActions,
  MessageAvatar,
  MessageContent,
} from '../components/Message';
import Modal from '../components/Modal';
import PromptComposer, { type PromptComposerItem } from '../components/PromptComposer';
import SourcePreviewPanel from '../components/SourcePreviewPanel';
import UploadPanel from '../components/UploadPanel';
import LiveVoiceOverlay from '../components/voice/LiveVoiceOverlay';
import type { LiveAskFn, LiveAskResult } from '../hooks/useLiveVoice';
import type { WorkspaceContextValue } from '../layouts/AppLayout';
import { ask, ChatError, getConversation } from '../services/chatService';
import { getDocument, isViewableDocument, listDocuments } from '../services/documentService';
import { session } from '../services/session';
import type { ChatAnswer, ChatSource, ConversationMessage, Document } from '../types';

const QUESTION_MAX = 4000;
const SCOPE_WARNING = 'Select Private Docs, Public Knowledge, or @mention a document to ask.';

/** Extra hooks used when a question comes from the live voice screen. */
interface LiveHooks {
  onToken?: (chunk: string) => void;
  signal?: AbortSignal;
  onSettled?: (result: LiveAskResult) => void;
}

interface Turn {
  id: string;
  question: string;
  text: string;
  answer: ChatAnswer | null;
  error: string | null;
  pending: boolean;
  status?: string;
  createdAt: string;
  elapsedSeconds?: number;
}

const STATUS_LABELS: Record<string, string> = {
  routing: 'Understanding your question…',
  searching: 'Searching your documents…',
  generating: 'Writing answer…',
};

function getStatusLabel(stage?: string): string {
  if (!stage) return 'Searching your documents…';
  return STATUS_LABELS[stage] ?? 'Thinking…';
}

function getSourceBadge(answer: ChatAnswer | null): { label: string; variant: 'documents' | 'general' } | null {
  if (answer?.answer_source === 'documents') {
    return { label: 'From your documents', variant: 'documents' };
  }
  if (answer?.answer_source === 'general') {
    return { label: 'General answer · not from your documents', variant: 'general' };
  }
  return null;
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
            injection_detected: reply.injection_detected,
            comparison: reply.comparison,
            answer_source: reply.answer_source,
            timings_ms: reply.timings_ms,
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
  const user = session?.user ?? null;
  const outlet = useOutletContext<WorkspaceContextValue | null>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();

  const conversationParam = searchParams.get('c');
  const newParam = searchParams.get('new');

  const [conversationId, setConversationId] = useState<string | null>(conversationParam);
  const [title, setTitle] = useState('New chat');
  const { titles } = useChatOrganizer(user?.id);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [loadingThread, setLoadingThread] = useState(false);

  const [docs, setDocs] = useState<Document[]>([]);
  const initialAskDoc = (location.state as { askDoc?: string } | null)?.askDoc;
  const [input, setInput] = useState(() => (initialAskDoc ? `@${initialAskDoc} ` : ''));
  const [includePrivate, setIncludePrivate] = useState(true);
  const [includePublic, setIncludePublic] = useState(true);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [inspectorSource, setInspectorSource] = useState<ChatSource | null>(null);
  const [fallbackInspectorDoc, setFallbackInspectorDoc] = useState<Document | null>(null);
  // Side panel that opens the cited file and highlights the passage.
  const [preview, setPreview] = useState<{ sources: ChatSource[]; marker: number | null } | null>(null);
  const [previewWidth, setPreviewWidth] = useState(0);
  const openPreview = useCallback((sources: ChatSource[], marker: number | null = null) => {
    if (sources.length) setPreview({ sources, marker: marker ?? sources[0].marker });
  }, []);
  const closePreview = useCallback(() => setPreview(null), []);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [scopeWarning, setScopeWarning] = useState<string | null>(null);
  const [liveOpen, setLiveOpen] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const isStreamingRef = useRef(false);
  const streamEndRef = useRef<HTMLDivElement>(null);
  const conversationIdRef = useRef<string | null>(conversationId);
  const turnsLengthRef = useRef<number>(turns.length);
  conversationIdRef.current = conversationId;
  turnsLengthRef.current = turns.length;

  useEffect(() => {
    const askDoc = (location.state as { askDoc?: string } | null)?.askDoc;
    if (askDoc) {
      setInput(`@${askDoc} `);
    }
  }, [location.state]);

  useEffect(() => {
    listDocuments()
      .then(setDocs)
      .catch(() => setDocs([]));
  }, []);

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
      setLoadingThread(false);
      setConversationId(null);
      setTitle('New chat');
      setTurns([]);
      setPreview(null);
      return;
    }
    if (!conversationParam) {
      setLoadingThread(false);
      setConversationId(null);
      setTitle('New chat');
      setTurns([]);
      setPreview(null);
      return;
    }
    if (conversationParam === conversationIdRef.current && turnsLengthRef.current > 0) {
      setLoadingThread(false);
      return;
    }
    // Another chat was opened: its sources are different, so close the old file.
    setPreview(null);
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

  const lastTurnText = turns[turns.length - 1]?.text;
  useEffect(() => {
    streamEndRef.current?.scrollIntoView?.({ behavior: 'smooth' });
  }, [turns.length, lastTurnText]);

  const indexedDocs = useMemo(() => docs.filter((d) => d.status === 'indexed'), [docs]);
  const mentionItems = useMemo<PromptComposerItem[]>(
    () =>
      indexedDocs.map((d) => ({
        value: d.id,
        label: d.filename,
        description: d.visibility === 'public' ? 'Public' : 'Private',
        icon: <FileText size={12} />,
      })),
    [indexedDocs],
  );
  const commandItems = useMemo<PromptComposerItem[]>(
    () => [
      { value: 'summarize', label: 'summarize', description: 'Summarize key points from a document' },
      { value: 'compare', label: 'compare', description: 'Compare two indexed documents' },
    ],
    [],
  );
  const latestSourcesTurn = useMemo(() => {
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      if (turns[i].answer?.sources?.length) {
        return {
          id: turns[i].id,
          question: turns[i].question,
          sources: turns[i].answer!.sources,
        };
      }
    }
    return null;
  }, [turns]);
  const latestSources = latestSourcesTurn?.sources ?? [];

  const sendQuestion = useCallback(
    async (rawQuestion: string, live?: LiveHooks): Promise<boolean> => {
      const question = rawQuestion.trim();
      if (!question) return false;
      const lowerQuestion = question.toLowerCase();
      const hasDocMention = indexedDocs.some((d) =>
        lowerQuestion.includes(`@${d.filename.toLowerCase()}`),
      );
      if (!includePrivate && !includePublic && !hasDocMention) {
        setScopeWarning(SCOPE_WARNING);
        return false;
      }
      if (isStreamingRef.current) return false;
      setScopeWarning(null);

      isStreamingRef.current = true;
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
      if (live?.signal) {
        if (live.signal.aborted) controller.abort();
        else live.signal.addEventListener('abort', () => controller.abort(), { once: true });
      }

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
            onStatus: (stage) => {
              setTurns((prev) =>
                prev.map((t) => (t.id === turnId ? { ...t, status: stage } : t)),
              );
            },
            onToken: (chunk) => {
              setTurns((prev) =>
                prev.map((t) => (t.id === turnId ? { ...t, text: t.text + chunk } : t)),
              );
              live?.onToken?.(chunk);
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
        live?.onSettled?.({ answer: answer.answer, error: null });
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
        live?.onSettled?.({
          answer: null,
          error: message,
          status: err instanceof ChatError ? err.status : undefined,
        });
      } finally {
        isStreamingRef.current = false;
        abortRef.current = null;
      }
      return true;
    },
    [conversationId, includePrivate, includePublic, indexedDocs, navigate, outlet],
  );

  // Live voice asks through the same pipeline, so its turns land in this conversation.
  const sendQuestionRef = useRef(sendQuestion);
  sendQuestionRef.current = sendQuestion;
  const askLive = useCallback<LiveAskFn>(async (question, { onToken, signal }) => {
    let result: LiveAskResult = { answer: null, error: 'Could not get an answer right now.' };
    const accepted = await sendQuestionRef.current(question, {
      onToken,
      signal,
      onSettled: (r) => {
        result = r;
      },
    });
    if (!accepted) {
      return {
        answer: null,
        error: isStreamingRef.current ? 'Another answer is still being written.' : SCOPE_WARNING,
        status: 409,
      };
    }
    return result;
  }, []);

  function handleCopy(id: string, text: string) {
    void navigator.clipboard?.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1500);
  }

  const isStreaming = turns.some((t) => t.pending);
  const openChat = conversationId ? outlet?.conversations?.find((c) => c.id === conversationId) : undefined;

  return (
    <div className="ws-chat" style={previewWidth ? { paddingRight: previewWidth } : undefined}>
      {/* Top Bar */}
      <header className="ws-topbar">
        <div className="ws-topbar__left">
          <button
            type="button"
            className={outlet?.sidebarCollapsed ? 'ws-icon-btn' : 'ws-icon-btn ws-mobile-only'}
            aria-label="Show sidebar"
            title="Show sidebar"
            onClick={() => outlet?.toggleSidebar()}
          >
            <PanelLeft size={16} />
          </button>
          <span className="ws-topbar__title">{(conversationId && titles[conversationId]) || title}</span>
          {openChat && (
            <ChatMenu
              key={openChat.id}
              inTitle
              chat={openChat}
              userId={user?.id}
              onDelete={(id) => outlet?.requestDeleteConversation?.(id)}
            />
          )}
        </div>
        <div className="ws-topbar__actions">
          {outlet?.toggleSnow && (
            <button
              type="button"
              className={outlet.snowOn ? 'ws-icon-btn ws-snow-toggle is-on' : 'ws-icon-btn ws-snow-toggle'}
              aria-pressed={Boolean(outlet.snowOn)}
              aria-label={outlet.snowOn ? 'Turn snow off' : 'Turn snow on'}
              title={
                outlet.snowOn
                  ? 'Turn snow off. Tip: hold the mouse on an empty spot, then drag and let go to throw a snowball'
                  : 'Turn snow on'
              }
              onClick={outlet.toggleSnow}
            >
              <Snowflake size={16} />
            </button>
          )}
          {latestSources.length > 0 && (
            <button
              type="button"
              className="ws-pill-btn"
              aria-pressed={Boolean(preview)}
              onClick={() => (preview ? closePreview() : openPreview(latestSources))}
            >
              <BookOpen size={14} />
              <span>Sources ({latestSources.length})</span>
            </button>
          )}
          <ThemeToggle />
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
            <ChatWelcome
              key={newParam ?? 'new'}
              user={user}
              documents={indexedDocs.map((d) => d.filename)}
              onAsk={(question) => void sendQuestion(question)}
            />
          ) : (
            turns.map((turn, idx) => {
              const ans = turn.answer;
              const isLast = idx === turns.length - 1;

              return (
                <Fragment key={turn.id}>
                  {/* User Pill */}
                  <Message from="user">
                    <div style={{ display: 'flex', alignItems: 'flex-end', gap: 8, justifyContent: 'flex-end', width: '100%' }}>
                      <MessageContent className="ws-user-pill">{turn.question}</MessageContent>
                      <MessageAvatar
                        src={user?.avatar_url}
                        name={user?.full_name ?? user?.email}
                        size={26}
                      />
                    </div>
                    <span className="ws-turn-time">
                      {new Date(turn.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </Message>

                  {/* Assistant Card */}
                  <Message from="assistant">
                    <div className="ws-card">
                      <div className="ws-card__head">
                        <div className="ws-card__identity">
                          <span>Aether Link</span>
                          <span className="ws-card__model">· Grounded RAG</span>
                          {!turn.pending && (() => {
                            const badge = getSourceBadge(ans);
                            return badge ? (
                              <span className={`ws-source-badge ws-source-badge--${badge.variant}`}>
                                {badge.label}
                              </span>
                            ) : null;
                          })()}
                        </div>
                        <div className="ws-card__meta">
                          {turn.pending
                            ? 'Thinking...'
                            : turn.elapsedSeconds
                              ? `${turn.elapsedSeconds.toFixed(1)}s`
                              : typeof ans?.timings_ms?.total === 'number'
                                ? `${(ans.timings_ms.total / 1000).toFixed(1)}s`
                                : ans?.sources?.length
                                  ? `${ans.sources.length} source${ans.sources.length === 1 ? '' : 's'}`
                                  : ''}
                        </div>
                      </div>

                      <MessageContent className="ws-card__body">
                        {turn.error ? (
                          <span style={{ color: 'var(--ws-red)' }}>{turn.error}</span>
                        ) : turn.text ? (
                          <Markdown
                            content={turn.text}
                            renderCitation={(marker) => {
                              const source = (ans?.sources ?? []).find((s) => s.marker === marker);
                              if (!source) return null;
                              return <AICitation source={source} onSelect={setInspectorSource} />;
                            }}
                          />
                        ) : (
                          <span style={{ color: 'var(--ws-muted)' }}>{getStatusLabel(turn.status)}</span>
                        )}
                      </MessageContent>

                      {ans?.comparison && (
                        <div className="ws-card__comparison" style={{ marginTop: 12, fontSize: '0.875rem', color: 'var(--ws-muted)' }}>
                          <strong>Comparison:</strong> {`${ans.comparison.documents?.length ?? 0} documents compared`}
                        </div>
                      )}
                    </div>

                    {/* Action Row */}
                    {!turn.pending && (turn.text || turn.error) && (
                      <MessageActions>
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
                            onClick={() => openPreview(ans.sources)}
                          >
                            <BookOpen size={14} />
                          </button>
                        )}
                      </MessageActions>
                    )}

                    {/* Follow-up Suggestion Pills */}
                    {isLast && !turn.pending && ans && (
                      <div className="ws-pills" style={{ marginTop: 10 }}>
                        {ans.sources.length > 0 && (
                          <button
                            type="button"
                            className="ws-pill-btn"
                            onClick={() => openPreview(ans.sources)}
                          >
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
                  </Message>
                </Fragment>
              );
            })
          )}
          <div ref={streamEndRef} />
        </div>
      </div>

      {/* Bottom Composer */}
      <div className="ws-composer-wrap">
        <PromptComposer
          value={input}
          onValueChange={(val) => {
            setInput(val);
            if (scopeWarning) setScopeWarning(null);
          }}
          onSubmit={({ text }) => sendQuestion(text)}
          onStop={() => abortRef.current?.abort()}
          status={scopeWarning ? 'error' : isStreaming ? 'streaming' : 'ready'}
          errorMessage={scopeWarning ?? undefined}
          mentions={mentionItems}
          commands={commandItems}
          accept={false}
          maxLength={QUESTION_MAX}
          counter="characters"
          voiceEnabled
          liveEnabled
          liveActive={liveOpen}
          onLiveStart={() => setLiveOpen(true)}
          placeholder="Ask anything about your documents"
          header={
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
          }
          actions={
            <>
              <button
                type="button"
                className="ws-icon-btn"
                title="Upload document"
                aria-label="Upload document"
                onClick={() => setUploadOpen(true)}
              >
                <Plus size={16} />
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
            </>
          }
        />
        <div className="ws-disclaimer">
          Aether Link answers from your indexed documents. Check citations before you ship.
        </div>
      </div>

      <SourcePreviewPanel
        open={Boolean(preview)}
        sources={preview?.sources ?? []}
        activeMarker={preview?.marker ?? null}
        onSelect={(marker) => setPreview((p) => (p ? { ...p, marker } : p))}
        onClose={closePreview}
        onLayoutWidth={setPreviewWidth}
        onOpenFullViewer={(src) => {
          const pageQuery = src.page != null && src.page >= 1 ? `?page=${src.page}` : '';
          navigate(`/documents/${encodeURIComponent(src.document_id)}/view${pageQuery}`, {
            state: { returnTo: `${location.pathname}${location.search}` },
          });
        }}
      />

      {inspectorSource && (
        <EvidenceInspector
          source={inspectorSource}
          onClose={() => setInspectorSource(null)}
          canOpenViewer={canOpenInspectorDoc}
          onOpenViewer={(src) => {
            // Open the file next to the chat with the cited part highlighted.
            const turnSources =
              turns.find((t) => t.answer?.sources?.some((s) => s === src))?.answer?.sources ?? [src];
            setInspectorSource(null);
            openPreview(turnSources, src.marker);
          }}
        />
      )}

      <LiveVoiceOverlay open={liveOpen} onClose={() => setLiveOpen(false)} ask={askLive} />

      {/* Quick Upload Modal from Chat Composer */}
      <Modal open={uploadOpen} onClose={() => setUploadOpen(false)} title="Upload Document">
        <UploadPanel
          embedded
          onUploaded={(doc) => {
            setDocs((prev) => [doc, ...prev]);
            setUploadOpen(false);
            void outlet?.refreshSidebar();
          }}
        />
      </Modal>
    </div>
  );
}
