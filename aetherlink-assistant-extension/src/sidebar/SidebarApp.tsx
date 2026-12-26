import { useEffect, useState } from "react";
import iconUrl from "../images/icon.png";
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  FolderOpen,
  LogIn,
  LogOut,
  MessageSquare,
  MessageSquarePlus,
  Moon,
  PanelLeft,
  Plus,
  RefreshCw,
  Sun,
  Trash2,
  Upload,
} from "lucide-react";
import { Button } from "../components/ui/button";
import { Card } from "../components/ui/card";
import { ScrollArea } from "../components/ui/scroll-area";
import ChatInput from "../components/ChatInput";
import { useLiveVoice } from "../hooks/useLiveVoice";
import { Volume2, VolumeX, Square } from "lucide-react";
import ChatMessage from "../components/ChatMessage";
import { CollectionsPanel } from "../components/CollectionsPanel";
import {
  askRag,
  clearOpenRagTabs,
  createRagCollection,
  deleteBackendConversation,
  fetchCollections,
  fetchConversationMessages,
  fetchConversations,
  fetchCourseResources,
  fetchEnrolledCourses,
  getMoodleSessionFromActiveTab,
  getRagConfig,
  syncFromOpenRagTab,
  uploadLocalFile,
  uploadMoodleResource,
  type MoodleCourse,
  type MoodleResource,
  type RagCollection,
  type RagUser,
} from "../lib/rag-api";

interface ChatItem {
  id: string;
  role: "user" | "assistant";
  content: string;
}

export default function SidebarApp() {
  const [dark, setDark] = useState(() => window.matchMedia("(prefers-color-scheme: dark)").matches);
  const [tab, setTab] = useState<"courses" | "collections" | "ask">("courses");
  const [chatVisibility, setChatVisibility] = useState<"all" | "private" | "public">("all");

  const [isSignedIn, setIsSignedIn] = useState(false);
  const [user, setUser] = useState<RagUser | null>(null);
  const [frontendUrl, setFrontendUrl] = useState("http://localhost:3000");
  const [collections, setCollections] = useState<RagCollection[]>([]);
  const [selectedCollectionId, setSelectedCollectionId] = useState("");
  const [newCollectionName, setNewCollectionName] = useState("");
  const [ragStatus, setRagStatus] = useState("Checking RAG session...");

  const [moodleBase, setMoodleBase] = useState("");
  const [courses, setCourses] = useState<MoodleCourse[]>([]);
  const [coursesStatus, setCoursesStatus] = useState("Open any Moodle LMS tab and click Load.");
  const [loadingCourses, setLoadingCourses] = useState(false);
  const [expandedCourses, setExpandedCourses] = useState<Record<number, boolean>>({});
  const [courseResources, setCourseResources] = useState<Record<number, MoodleResource[]>>({});
  const [resourceStatus, setResourceStatus] = useState<Record<string, { label: string; error?: string }>>({});
  const [syncingCourse, setSyncingCourse] = useState<Record<number, string>>({});

  const [messages, setMessages] = useState<ChatItem[]>([]);
  const [asking, setAsking] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [sessions, setSessions] = useState<{ id: string; title: string; updatedAt: number; messages: ChatItem[] }[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);

  useEffect(() => {
    if (!isSignedIn) return;
    fetchConversations().then((remote) => {
      if (remote.length === 0) return;
      setSessions((prev) => {
        const localMap = new Map(prev.map((s) => [s.id, s]));
        return remote.map((r) => ({
          id: r.id,
          title: r.title || "Untitled chat",
          updatedAt: r.updated_at ? Date.parse(r.updated_at) : Date.now(),
          messages: localMap.get(r.id)?.messages || [],
        }));
      });
    });
  }, [isSignedIn, historyOpen]);

  useEffect(() => {
    if (messages.length === 0) return;
    setSessions((prev) => {
      const firstUser = messages.find((m) => m.role === "user")?.content || "New chat";
      const title = firstUser.slice(0, 40) + (firstUser.length > 40 ? "…" : "");
      const id = activeSessionId || `chat-${Date.now()}`;
      if (!activeSessionId) setActiveSessionId(id);
      const next = [
        { id, title, updatedAt: Date.now(), messages },
        ...prev.filter((s) => s.id !== id),
      ].slice(0, 30);
      chrome.storage.local.set({ aetherlink_chat_sessions: next });
      return next;
    });
  }, [messages]);

  function startNewChat() {
    setActiveSessionId(`chat-${Date.now()}`);
    setMessages([]);
    setHistoryOpen(false);
  }

  async function selectSession(id: string) {
    setActiveSessionId(id);
    setHistoryOpen(false);
    const found = sessions.find((s) => s.id === id);
    if (found && found.messages.length > 0) {
      setMessages(found.messages);
      return;
    }
    const msgs = await fetchConversationMessages(id);
    setMessages(
      msgs.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
      })),
    );
  }

  function deleteSession(id: string) {
    deleteBackendConversation(id).catch(() => {});
    setSessions((prev) => {
      const next = prev.filter((s) => s.id !== id);
      chrome.storage.local.set({ aetherlink_chat_sessions: next });
      if (activeSessionId === id) {
        setActiveSessionId(next[0]?.id ?? null);
        setMessages(next[0]?.messages ?? []);
      }
      return next;
    });
  }

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);

  async function initRag() {
    const cfg = await getRagConfig();
    setFrontendUrl(cfg.frontendUrl);
    let token = cfg.token;
    if (!token) {
      token = (await syncFromOpenRagTab()) || "";
    }
    if (!token) {
      setIsSignedIn(false);
      setUser(null);
      setRagStatus("Not signed in to RAG.");
      return;
    }
    setIsSignedIn(true);
    setUser(cfg.user);
    setSelectedCollectionId(cfg.collectionId);
    try {
      const cols = await fetchCollections();
      setCollections(cols);
      setRagStatus(`Connected (${cols.length} collection${cols.length === 1 ? "" : "s"})`);
    } catch (err) {
      setRagStatus(err instanceof Error ? err.message : "Failed to connect to RAG");
    }
  }

  useEffect(() => {
    initRag();
    const onStorageChange = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "local" && (changes.ragToken || changes.ragUser)) {
        initRag();
      }
    };
    chrome.storage.onChanged.addListener(onStorageChange);
    return () => chrome.storage.onChanged.removeListener(onStorageChange);
  }, []);

  async function handleSignIn() {
    await chrome.tabs.create({ url: `${frontendUrl}/login` });
  }

  async function handleSignOut() {
    await chrome.storage.local.remove(["ragToken", "ragRefreshToken", "ragCollectionId", "ragUser"]);
    await clearOpenRagTabs();
    setIsSignedIn(false);
    setUser(null);
    setCollections([]);
    setSelectedCollectionId("");
    setRagStatus("Signed out of RAG.");
  }

  async function handleCreateCollection() {
    const name = newCollectionName.trim();
    if (!name) return;
    try {
      const col = await createRagCollection(name);
      setNewCollectionName("");
      const cols = await fetchCollections();
      setCollections(cols);
      setSelectedCollectionId(col.id);
      await chrome.storage.local.set({ ragCollectionId: col.id });
      setRagStatus(`Created "${col.name}"`);
    } catch (err) {
      setRagStatus(err instanceof Error ? err.message : "Create failed");
    }
  }

  async function handleLoadCourses() {
    setLoadingCourses(true);
    setCoursesStatus("Reading Moodle session...");
    try {
      const session = await getMoodleSessionFromActiveTab();
      setMoodleBase(session.moodleBase);
      const list = await fetchEnrolledCourses(session.moodleBase, session.sesskey);
      setCourses(list);
      setCoursesStatus(`Found ${list.length} course(s).`);
    } catch (err) {
      setCoursesStatus(err instanceof Error ? err.message : "Failed to load courses");
    } finally {
      setLoadingCourses(false);
    }
  }

  async function toggleCourse(courseId: number) {
    const next = !expandedCourses[courseId];
    setExpandedCourses((prev) => ({ ...prev, [courseId]: next }));
    if (next && !courseResources[courseId] && moodleBase) {
      try {
        const items = await fetchCourseResources(moodleBase, courseId);
        setCourseResources((prev) => ({ ...prev, [courseId]: items }));
      } catch (err) {
        setCoursesStatus(err instanceof Error ? err.message : "Failed to load resources");
      }
    }
  }

  async function handleSendResource(item: MoodleResource, collectionIdOverride?: string): Promise<boolean> {
    const targetCollectionId = collectionIdOverride ?? selectedCollectionId;
    setResourceStatus((prev) => ({ ...prev, [item.url]: { label: "Sending..." } }));
    try {
      const result = await uploadMoodleResource(item, targetCollectionId);
      setResourceStatus((prev) => ({ ...prev, [item.url]: { label: result } }));
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Upload failed";
      setResourceStatus((prev) => ({ ...prev, [item.url]: { label: "Retry", error: msg } }));
      return false;
    }
  }

  async function handleSyncCourse(course: MoodleCourse) {
    if (!isSignedIn || !moodleBase) return;
    setSyncingCourse((prev) => ({ ...prev, [course.id]: "Fetching..." }));
    try {
      const items = courseResources[course.id] || (await fetchCourseResources(moodleBase, course.id));
      setCourseResources((prev) => ({ ...prev, [course.id]: items }));
      if (!items.length) {
        setSyncingCourse((prev) => ({ ...prev, [course.id]: "No files" }));
        return;
      }
      const targetName = (course.shortname || course.fullname).trim();
      let col = collections.find((c) => c.name === targetName);
      if (!col) col = await createRagCollection(targetName);
      const cols = await fetchCollections();
      setCollections(cols);
      setSelectedCollectionId(col.id);
      await chrome.storage.local.set({ ragCollectionId: col.id });

      let failCount = 0;
      for (let i = 0; i < items.length; i++) {
        const currentLabel = resourceStatus[items[i].url]?.label;
        if (currentLabel === "Sent ✓" || currentLabel === "Duplicate") continue;

        setSyncingCourse((prev) => ({ ...prev, [course.id]: `Syncing ${i + 1}/${items.length}` }));
        const ok = await handleSendResource(items[i], col.id);
        if (!ok) failCount++;

        if (i < items.length - 1) {
          await new Promise((r) => setTimeout(r, 1500));
        }
      }

      if (failCount > 0) {
        setSyncingCourse((prev) => ({ ...prev, [course.id]: `${failCount} failed` }));
        setCoursesStatus(`Sync finished with ${failCount} error(s). Check the red messages below.`);
      } else {
        setSyncingCourse((prev) => ({ ...prev, [course.id]: "Synced ✓" }));
      }
    } catch (err) {
      setSyncingCourse((prev) => ({ ...prev, [course.id]: "Retry" }));
      setCoursesStatus(err instanceof Error ? err.message : "Sync failed");
    }
  }

  const liveVoice = useLiveVoice({
    ask: async (question, { onToken }) => {
      setMessages((prev) => [...prev, { id: `u-${Date.now()}`, role: "user", content: question }]);
      try {
        const answer = await askRag(question, {
          collectionId: selectedCollectionId || undefined,
        });
        setMessages((prev) => [...prev, { id: `a-${Date.now()}`, role: "assistant", content: answer }]);
        onToken(answer);
        return { answer, error: null };
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Failed to get answer.";
        return { answer: null, error: msg };
      }
    },
  });

  async function handleAsk(text: string) {
    const userMsg: ChatItem = { id: crypto.randomUUID(), role: "user", content: text };
    setMessages((prev) => [...prev, userMsg]);
    setAsking(true);
    try {
      const answer = await askRag(text, {
        collectionId: selectedCollectionId || undefined,
        visibility: chatVisibility,
      });
      setMessages((prev) => [...prev, { id: crypto.randomUUID(), role: "assistant", content: answer }]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Ask failed";
      setMessages((prev) => [...prev, { id: crypto.randomUUID(), role: "assistant", content: `Error: ${msg}` }]);
    } finally {
      setAsking(false);
    }
  }

  async function handleChatUpload(file: File) {
    const vis = chatVisibility === "public" ? "public" : "private";
    setMessages((prev) => [
      ...prev,
      { id: crypto.randomUUID(), role: "user", content: `Uploading ${file.name} (${vis})...` },
    ]);
    try {
      const res = await uploadLocalFile(file, vis, selectedCollectionId || undefined);
      setMessages((prev) => [
        ...prev,
        { id: crypto.randomUUID(), role: "assistant", content: `${file.name}: ${res}` },
      ]);
      const cols = await fetchCollections();
      setCollections(cols);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Upload failed";
      setMessages((prev) => [
        ...prev,
        { id: crypto.randomUUID(), role: "assistant", content: `Upload error: ${msg}` },
      ]);
    }
  }

  return (
    <div className="flex h-screen flex-col bg-background text-foreground">
      {/* Header */}
      <header className="flex items-center justify-between border-b border-border bg-sidebar px-3 py-2">
        <div className="flex items-center gap-2">
          <img src={iconUrl} alt="AetherLink" className="h-7 w-7 rounded-md object-contain" />
          <span className="text-sm font-semibold tracking-tight">AetherLink</span>
        </div>
        <div className="flex items-center gap-1">
          <Button
            variant={tab === "courses" ? "default" : "ghost"}
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={() => setTab("courses")}
          >
            <BookOpen className="mr-1 h-3.5 w-3.5" />
            Courses
          </Button>
          <Button
            variant={tab === "collections" ? "default" : "ghost"}
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={() => setTab("collections")}
          >
            <FolderOpen className="mr-1 h-3.5 w-3.5" />
            Collections
          </Button>
          <Button
            variant={tab === "ask" ? "default" : "ghost"}
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={() => setTab("ask")}
          >
            <MessageSquare className="mr-1 h-3.5 w-3.5" />
            Ask AI
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            onClick={() => setDark((d) => !d)}
            title="Toggle theme"
          >
            {dark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
          </Button>
        </div>
      </header>

      {/* Compact RAG Auth & Collection Bar */}
      <div className="border-b border-border bg-muted/50 px-3 py-2 space-y-2">
        <div className="flex items-center justify-between gap-2">
          {isSignedIn && user ? (
            <div className="flex items-center gap-2 min-w-0">
              <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/15 text-[11px] font-semibold text-primary">
                {(user.full_name || user.email || "U").charAt(0).toUpperCase()}
              </div>
              <div className="min-w-0 leading-tight">
                <div className="truncate text-xs font-medium">{user.full_name || user.email}</div>
                {user.full_name && user.email && (
                  <div className="truncate text-[10px] text-muted-foreground">{user.email}</div>
                )}
              </div>
            </div>
          ) : (
            <span className="truncate text-xs text-muted-foreground" title={ragStatus}>
              {ragStatus}
            </span>
          )}
          {isSignedIn ? (
            <Button variant="ghost" size="sm" className="h-6 px-2 text-xs shrink-0" onClick={handleSignOut}>
              <LogOut className="mr-1 h-3 w-3" />
              Sign out
            </Button>
          ) : (
            <Button size="sm" className="h-6 px-2 text-xs shrink-0" onClick={handleSignIn}>
              <LogIn className="mr-1 h-3 w-3" />
              Sign in
            </Button>
          )}
        </div>

        {isSignedIn && (
          <div className="flex items-center gap-1.5">
            <select
              value={selectedCollectionId}
              onChange={(e) => {
                setSelectedCollectionId(e.target.value);
                chrome.storage.local.set({ ragCollectionId: e.target.value });
              }}
              className="h-7 flex-1 rounded-md border border-border bg-background px-2 text-xs"
            >
              <option value="">Default (No collection)</option>
              {collections.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={newCollectionName}
              onChange={(e) => setNewCollectionName(e.target.value)}
              placeholder="New..."
              className="h-7 w-24 rounded-md border border-border bg-background px-2 text-xs"
            />
            <Button size="icon" variant="secondary" className="h-7 w-7 shrink-0" onClick={handleCreateCollection}>
              <Plus className="h-3.5 w-3.5" />
            </Button>
          </div>
        )}
      </div>

      {/* Main Content */}
      {tab === "courses" ? (
        <ScrollArea className="flex-1 p-3">
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <Button className="w-full" size="sm" onClick={handleLoadCourses} disabled={loadingCourses}>
                <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${loadingCourses ? "animate-spin" : ""}`} />
                {loadingCourses ? "Loading..." : "Load My LMS Courses"}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">{coursesStatus}</p>

            {courses.map((course) => {
              const isOpen = !!expandedCourses[course.id];
              const items = courseResources[course.id] || [];
              const syncLabel = syncingCourse[course.id] || "Sync All";
              return (
                <Card key={course.id} className="p-2.5 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => toggleCourse(course.id)}
                      className="flex flex-1 items-start gap-1.5 text-left text-xs font-medium hover:text-primary"
                    >
                      {isOpen ? (
                        <ChevronDown className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <ChevronRight className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      )}
                      <span>{course.fullname}</span>
                    </button>
                    <Button
                      size="sm"
                      variant="secondary"
                      className="h-6 px-2 text-[11px] shrink-0"
                      onClick={() => handleSyncCourse(course)}
                    >
                      <Upload className="mr-1 h-3 w-3" />
                      {syncLabel}
                    </Button>
                  </div>

                  {isOpen && (
                    <ul className="space-y-1.5 border-t border-border pt-2">
                      {items.length === 0 ? (
                        <li className="text-xs text-muted-foreground">No resource links found.</li>
                      ) : (
                        items.map((item) => {
                          const st = resourceStatus[item.url];
                          return (
                            <li key={item.url} className="space-y-0.5">
                              <div className="flex items-center justify-between gap-2 text-xs">
                                <a
                                  href={item.url}
                                  target="_blank"
                                  rel="noreferrer"
                                  title={st?.error || item.title}
                                  className="truncate text-primary hover:underline"
                                >
                                  {item.title}
                                </a>
                                <Button
                                  size="sm"
                                  variant={st?.error ? "destructive" : "outline"}
                                  className="h-6 px-2 text-[11px] shrink-0"
                                  title={st?.error}
                                  disabled={st?.label === "Sending..." || st?.label === "Sent ✓"}
                                  onClick={() => handleSendResource(item)}
                                >
                                  {st?.label || "Send"}
                                </Button>
                              </div>
                              {st?.error && (
                                <p className="text-[11px] text-destructive leading-tight">{st.error}</p>
                              )}
                            </li>
                          );
                        })
                      )}
                    </ul>
                  )}
                </Card>
              );
            })}
          </div>
        </ScrollArea>
      ) : tab === "collections" ? (
        <ScrollArea className="flex-1 p-3">
          <CollectionsPanel
            isSignedIn={isSignedIn}
            collections={collections}
            selectedCollectionId={selectedCollectionId}
            onSelectCollection={(id) => {
              setSelectedCollectionId(id);
              chrome.storage.local.set({ ragCollectionId: id });
            }}
            onRefreshCollections={async () => {
              const cols = await fetchCollections();
              setCollections(cols);
            }}
          />
        </ScrollArea>
      ) : (
        <div className="relative flex flex-1 flex-col overflow-hidden">
          {historyOpen && (
            <>
              <div
                className="absolute inset-0 z-20 bg-black/40"
                onClick={() => setHistoryOpen(false)}
              />
              <div className="absolute inset-y-0 left-0 z-30 flex w-60 flex-col border-r border-border bg-background shadow-lg">
                <div className="flex items-center justify-between border-b border-border px-3 py-2">
                  <span className="text-xs font-semibold">Chat History</span>
                  <button
                    type="button"
                    onClick={startNewChat}
                    title="New chat"
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium hover:bg-muted"
                  >
                    <MessageSquarePlus className="size-3.5" />
                    New
                  </button>
                </div>
                <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
                  {sessions.length === 0 ? (
                    <p className="px-2 py-4 text-center text-[11px] text-muted-foreground">
                      No saved chats yet.
                    </p>
                  ) : (
                    sessions.map((s) => (
                      <div
                        key={s.id}
                        className={`group flex items-center justify-between rounded-md px-2 py-1.5 text-xs cursor-pointer ${
                          s.id === activeSessionId ? "bg-muted font-medium" : "hover:bg-muted/60"
                        }`}
                        onClick={() => selectSession(s.id)}
                      >
                        <span className="truncate flex-1">{s.title}</span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteSession(s.id);
                          }}
                          title="Delete chat"
                          className="ml-1 hidden rounded p-0.5 text-muted-foreground hover:text-red-500 group-hover:inline-flex"
                        >
                          <Trash2 className="size-3" />
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </>
          )}
          <div className="flex items-center justify-between border-b border-border px-3 py-1.5 text-[11px]">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setHistoryOpen((v) => !v)}
                title="Chat history"
                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <PanelLeft className="size-3.5" />
              </button>
              <button
                type="button"
                onClick={startNewChat}
                title="New chat"
                className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <MessageSquarePlus className="size-3.5" />
              </button>
              <span className="text-muted-foreground ml-1">Scope:</span>
            </div>
            <div className="flex items-center gap-1">
              {(["all", "private", "public"] as const).map((v) => (
                <Button
                  key={v}
                  size="sm"
                  variant={chatVisibility === v ? "default" : "ghost"}
                  className="h-5 px-2 text-[11px] capitalize"
                  onClick={() => setChatVisibility(v)}
                >
                  {v}
                </Button>
              ))}
            </div>
          </div>
          <ScrollArea className="flex-1 p-3">
            <div className="space-y-3">
              {messages.length === 0 && (
                <p className="text-center text-xs text-muted-foreground py-8">
                  Ask anything about your synced course materials.
                </p>
              )}
              {messages.map((m) => (
                <ChatMessage key={m.id} message={m} />
              ))}
            </div>
          </ScrollArea>
          <div className="border-t border-border p-2">
            {liveVoice.state !== "idle" && (
              <div className="mx-3 mb-1 rounded-lg border border-border bg-muted/50 px-3 py-2 text-xs flex flex-col gap-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium capitalize text-foreground">
                    Live Voice: {liveVoice.state}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={liveVoice.toggleMute}
                      className="p-1 rounded hover:bg-muted"
                      title={liveVoice.muted ? "Unmute" : "Mute"}
                    >
                      {liveVoice.muted ? <VolumeX className="size-3.5" /> : <Volume2 className="size-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={liveVoice.stop}
                      className="p-1 rounded text-red-500 hover:bg-muted"
                      title="Stop Live Voice"
                    >
                      <Square className="size-3.5 fill-current" />
                    </button>
                  </div>
                </div>
                {liveVoice.youText && (
                  <p className="text-muted-foreground truncate">You: {liveVoice.youText}</p>
                )}
                {liveVoice.replyText && (
                  <p className="text-foreground line-clamp-2">{liveVoice.replyText}</p>
                )}
                {liveVoice.notice && (
                  <p className="text-red-500">{liveVoice.notice.message}</p>
                )}
              </div>
            )}
            <ChatInput
              onSend={handleAsk}
              onUploadFile={handleChatUpload}
              onStartLiveVoice={liveVoice.start}
              disabled={asking || liveVoice.state !== "idle"}
            />
          </div>
        </div>
      )}
    </div>
  );
}
