export interface RagUser {
  id?: string;
  email?: string;
  full_name?: string;
  role?: string;
}

export interface RagCollection {
  id: string;
  name: string;
  document_count?: number;
}

export interface RagDocument {
  id: string;
  filename: string;
  status: string;
  visibility?: string;
  collection_id?: string | null;
  error_message?: string | null;
}

export interface MoodleCourse {
  id: number;
  fullname: string;
  shortname?: string;
}

export interface MoodleResource {
  title: string;
  url: string;
}

const DEFAULT_FRONTEND_URL = "http://localhost:3000";
const DEFAULT_BACKEND_URL = "http://127.0.0.1:8000";

export async function getRagConfig() {
  const saved = await chrome.storage.local.get([
    "ragFrontendUrl",
    "ragUrl",
    "ragToken",
    "ragRefreshToken",
    "ragCollectionId",
    "ragUser",
  ]);
  return {
    frontendUrl: (saved.ragFrontendUrl || DEFAULT_FRONTEND_URL).replace(/\/+$/, ""),
    backendUrl: (saved.ragUrl || DEFAULT_BACKEND_URL).replace(/\/+$/, ""),
    token: saved.ragToken || "",
    refreshToken: saved.ragRefreshToken || "",
    collectionId: saved.ragCollectionId || "",
    user: (saved.ragUser || null) as RagUser | null,
  };
}

export async function syncFromOpenRagTab(): Promise<string | null> {
  const tabs = await chrome.tabs.query({
    url: ["http://localhost:3000/*", "http://127.0.0.1:3000/*"],
  });
  for (const tab of tabs) {
    if (!tab.id) continue;
    try {
      const res = await chrome.tabs.sendMessage(tab.id, { type: "SYNC_RAG_SESSION" });
      if (res?.ragToken) return res.ragToken;
    } catch {
      // Tab may not have content script loaded yet
    }
  }
  return null;
}

export async function clearOpenRagTabs(): Promise<void> {
  const tabs = await chrome.tabs.query({
    url: ["http://localhost:3000/*", "http://127.0.0.1:3000/*"],
  });
  for (const tab of tabs) {
    if (!tab.id) continue;
    try {
      await chrome.tabs.sendMessage(tab.id, { type: "CLEAR_RAG_SESSION" });
    } catch {
      // ignore
    }
  }
}

export async function refreshRagToken(backendUrl: string): Promise<string | null> {
  const { ragRefreshToken } = await chrome.storage.local.get("ragRefreshToken");
  if (!ragRefreshToken) return null;
  const res = await fetch(`${backendUrl}/api/v1/auth/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refresh_token: ragRefreshToken }),
  });
  if (!res.ok) return null;
  const data = await res.json();
  await chrome.storage.local.set({
    ragToken: data.access_token,
    ...(data.refresh_token ? { ragRefreshToken: data.refresh_token } : {}),
  });
  return data.access_token;
}

export async function ragFetch(path: string, options: RequestInit = {}): Promise<Response> {
  const { backendUrl, token } = await getRagConfig();
  const makeReq = (t: string) =>
    fetch(`${backendUrl}${path}`, {
      ...options,
      headers: { ...(options.headers || {}), Authorization: `Bearer ${t}` },
    });

  let res = await makeReq(token);
  if (res.status === 401) {
    const synced = await syncFromOpenRagTab();
    if (synced && synced !== token) {
      res = await makeReq(synced);
    }
    if (res.status === 401) {
      const refreshed = await refreshRagToken(backendUrl);
      if (refreshed) res = await makeReq(refreshed);
    }
  }
  return res;
}

export async function fetchCollections(): Promise<RagCollection[]> {
  const res = await ragFetch("/api/v1/collections");
  if (res.status === 401 || res.status === 403) {
    throw new Error("RAG session expired. Click 'Sign in' to reconnect.");
  }
  if (!res.ok) throw new Error(`RAG error (${res.status})`);
  return res.json();
}

export async function createRagCollection(name: string): Promise<RagCollection> {
  const res = await ragFetch("/api/v1/collections", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || `Create failed (${res.status})`);
  }
  return res.json();
}

export async function fetchDocuments(collectionId?: string): Promise<RagDocument[]> {
  const res = await ragFetch("/api/v1/documents");
  if (!res.ok) throw new Error(`Failed to load documents (${res.status})`);
  const docs: RagDocument[] = await res.json();
  if (!collectionId) return docs;
  return docs.filter((d) => d.collection_id === collectionId);
}

export async function uploadLocalFile(
  file: File,
  visibility: "private" | "public" = "private",
  collectionId?: string,
): Promise<"Sent ✓" | "Duplicate"> {
  const form = new FormData();
  form.append("file", file, file.name);
  form.append("visibility", visibility);
  if (collectionId) form.append("collection_id", collectionId);

  const uploadRes = await ragFetch("/api/v1/documents", { method: "POST", body: form });
  if (uploadRes.status === 409) return "Duplicate";
  if (uploadRes.status === 429) throw new Error("Rate limit reached. Please wait a moment.");
  if (!uploadRes.ok) {
    const errData = await uploadRes.json().catch(() => ({}));
    throw new Error(errData.detail || `Upload failed (${uploadRes.status})`);
  }
  return "Sent ✓";
}

export async function askRag(
  query: string,
  options: { collectionId?: string; visibility?: "private" | "public" | "all" } = {},
): Promise<string> {
  const res = await ragFetch("/api/v1/chat/ask", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      question: query,
      ...(options.collectionId ? { collection_ids: [options.collectionId] } : {}),
      ...(options.visibility && options.visibility !== "all" ? { visibility: options.visibility } : {}),
    }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || `Ask failed (${res.status})`);
  }
  const data = await res.json();
  return data.answer || JSON.stringify(data);
}

export async function getMoodleSessionFromActiveTab(): Promise<{ moodleBase: string; sesskey: string }> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url?.startsWith("http")) {
    throw new Error("Switch to an open Moodle LMS tab first.");
  }
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    world: "MAIN",
    func: () => {
      const cfg = (window as unknown as { M?: { cfg?: { wwwroot?: string; sesskey?: string } } }).M?.cfg;
      const wwwroot = cfg?.wwwroot || window.location.origin;
      let sesskey = cfg?.sesskey || null;
      if (!sesskey) {
        const input = document.querySelector<HTMLInputElement>('input[name="sesskey"]');
        if (input?.value) sesskey = input.value;
      }
      if (!sesskey) {
        const link = document.querySelector<HTMLAnchorElement>('a[href*="sesskey="]');
        const match = link?.href.match(/sesskey=([^&]+)/);
        if (match) sesskey = match[1];
      }
      return { wwwroot, sesskey };
    },
  });
  if (!result?.sesskey) {
    throw new Error("Could not read Moodle sesskey. Make sure you are logged in.");
  }
  return { moodleBase: result.wwwroot, sesskey: result.sesskey };
}

export async function fetchEnrolledCourses(moodleBase: string, sesskey: string): Promise<MoodleCourse[]> {
  const url = `${moodleBase}/lib/ajax/service.php?sesskey=${encodeURIComponent(sesskey)}&info=core_course_get_enrolled_courses_by_timeline_classification`;
  const res = await fetch(url, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify([
      {
        index: 0,
        methodname: "core_course_get_enrolled_courses_by_timeline_classification",
        args: {
          offset: 0,
          limit: 0,
          classification: "all",
          sort: "fullname",
          customfieldname: "",
          customfieldvalue: "",
        },
      },
    ]),
  });
  const data = await res.json();
  if (data[0]?.error) {
    throw new Error(data[0].exception?.message || "Failed to load courses.");
  }
  return data[0].data.courses || [];
}

export async function fetchCourseResources(moodleBase: string, courseId: number): Promise<MoodleResource[]> {
  const res = await fetch(`${moodleBase}/course/resources.php?id=${courseId}`, {
    credentials: "include",
  });
  const html = await res.text();
  const doc = new DOMParser().parseFromString(html, "text/html");
  const links = [...doc.querySelectorAll<HTMLAnchorElement>('a[href*="/mod/resource/view.php"]')];
  return links.map((a) => ({
    title: a.textContent?.trim() || "Untitled",
    url: a.href,
  }));
}

const MIME_EXT_MAP: Record<string, string> = {
  "application/pdf": "pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/vnd.ms-powerpoint": "ppt",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.ms-excel": "xls",
  "text/csv": "csv",
  "text/markdown": "md",
  "application/xml": "xml",
  "text/xml": "xml",
  "text/plain": "txt",
};

export async function uploadMoodleResource(
  item: MoodleResource,
  collectionId?: string,
): Promise<"Sent ✓" | "Duplicate"> {
  let pdfRes = await fetch(item.url, { credentials: "include" });
  if (!pdfRes.ok) throw new Error(`Moodle fetch failed (${pdfRes.status})`);

  const contentType = pdfRes.headers.get("content-type") || "";
  if (contentType.includes("text/html")) {
    const html = await pdfRes.text();
    const doc = new DOMParser().parseFromString(html, "text/html");
    const pluginLink = doc.querySelector<HTMLElement>(
      'a[href*="pluginfile.php"], iframe[src*="pluginfile.php"], object[data*="pluginfile.php"]',
    );
    const directUrl =
      (pluginLink as HTMLAnchorElement | null)?.href ||
      (pluginLink as HTMLIFrameElement | null)?.src ||
      (pluginLink as HTMLObjectElement | null)?.data;
    if (!directUrl) {
      throw new Error("Could not find a direct file link on the Moodle resource page.");
    }
    pdfRes = await fetch(directUrl, { credentials: "include" });
    if (!pdfRes.ok) throw new Error(`Moodle file fetch failed (${pdfRes.status})`);
  }

  const blob = await pdfRes.blob();
  const baseName = item.title.replace(/[\\/:*?"<>|]/g, "_");
  const urlPath = new URL(pdfRes.url || item.url).pathname;
  const urlExt = urlPath.match(/\.([a-zA-Z0-9]{2,5})$/)?.[1]?.toLowerCase();
  const finalMime = (pdfRes.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const ext = urlExt || MIME_EXT_MAP[finalMime] || "pdf";
  const filename = baseName.toLowerCase().endsWith(`.${ext}`) ? baseName : `${baseName}.${ext}`;

  const form = new FormData();
  form.append("file", blob, filename);
  form.append("visibility", "private");
  if (collectionId) form.append("collection_id", collectionId);

  const uploadRes = await ragFetch("/api/v1/documents", { method: "POST", body: form });
  if (uploadRes.status === 409) return "Duplicate";
  if (uploadRes.status === 429) throw new Error("Rate limit reached. Please wait a moment.");
  if (!uploadRes.ok) {
    const errData = await uploadRes.json().catch(() => ({}));
    throw new Error(errData.detail || `Upload failed (${uploadRes.status})`);
  }
  return "Sent ✓";
}

export interface TranscriptionResponse {
  text: string;
  language: string | null;
}

export class TranscriptionError extends Error {
  constructor(
    message: string,
    public status?: number,
  ) {
    super(message);
    this.name = "TranscriptionError";
  }
}

export class SynthesisError extends Error {
  constructor(
    message: string,
    public status?: number,
  ) {
    super(message);
    this.name = "SynthesisError";
  }
}

function extensionForAudioMime(mimeType: string): string {
  const base = mimeType.split(";", 1)[0].trim().toLowerCase();
  if (base === "audio/mp4" || base === "audio/m4a" || base === "audio/x-m4a") return ".m4a";
  if (base === "audio/ogg") return ".ogg";
  if (base === "audio/wav" || base === "audio/x-wav") return ".wav";
  if (base === "audio/mpeg" || base === "audio/mp3") return ".mp3";
  return ".webm";
}

export async function transcribeAudio(
  blob: Blob,
  options: { language?: string | null; filename?: string; signal?: AbortSignal } = {},
): Promise<TranscriptionResponse> {
  if (!blob || blob.size === 0) {
    throw new Error("No audio was captured. Please try speaking again.");
  }
  if (blob.size > 10 * 1024 * 1024) {
    throw new Error("Recording exceeds the 10 MB upload limit. Please keep recordings shorter.");
  }

  const filename = options.filename ?? `recording${extensionForAudioMime(blob.type || "audio/webm")}`;
  const language = options.language === undefined ? "en" : options.language;

  const formData = new FormData();
  formData.append("file", blob, filename);
  if (language) {
    formData.append("language", language);
  }

  let res: Response;
  try {
    res = await ragFetch("/api/v1/speech/transcribe", {
      method: "POST",
      body: formData,
      signal: options.signal,
    });
  } catch (err) {
    throw new TranscriptionError(err instanceof Error ? err.message : "Failed to reach speech service.");
  }

  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new TranscriptionError(
      errData.detail || `Failed to transcribe audio (${res.status}).`,
      res.status,
    );
  }

  const data = (await res.json()) as TranscriptionResponse;
  return {
    text: typeof data?.text === "string" ? data.text.trim() : "",
    language: data?.language ?? null,
  };
}

export async function synthesizeSpeech(
  text: string,
  options: { voice?: string; speed?: number; signal?: AbortSignal } = {},
): Promise<ArrayBuffer> {
  let res: Response;
  try {
    res = await ragFetch("/api/v1/speech/synthesize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text,
        voice: options.voice,
        speed: options.speed ?? 1.0,
      }),
      signal: options.signal,
    });
  } catch {
    throw new SynthesisError("Voice reply failed.");
  }

  if (!res.ok) {
    throw new SynthesisError("Voice reply failed.", res.status);
  }
  return res.arrayBuffer();
}

export interface BackendConversationSummary {
  id: string;
  title: string;
  updated_at?: string;
}

export interface BackendConversationMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
}

export async function fetchConversations(): Promise<BackendConversationSummary[]> {
  const res = await ragFetch("/api/v1/chat/conversations");
  if (!res.ok) return [];
  const data = await res.json();
  return Array.isArray(data) ? data : [];
}

export async function fetchConversationMessages(
  conversationId: string,
): Promise<BackendConversationMessage[]> {
  const res = await ragFetch(`/api/v1/chat/conversations/${conversationId}`);
  if (!res.ok) return [];
  const data = await res.json();
  return Array.isArray(data?.messages) ? data.messages : [];
}

export async function deleteBackendConversation(conversationId: string): Promise<boolean> {
  const res = await ragFetch(`/api/v1/chat/conversations/${conversationId}`, {
    method: "DELETE",
  });
  return res.ok;
}
