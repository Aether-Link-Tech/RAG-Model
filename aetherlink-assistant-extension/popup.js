let moodleBase = "";

const statusEl = document.getElementById("status");
const coursesEl = document.getElementById("courses");
const loadBtn = document.getElementById("loadBtn");

const ragFrontendUrlEl = document.getElementById("ragFrontendUrl");
const ragUrlEl = document.getElementById("ragUrl");
const ragTokenEl = document.getElementById("ragToken");
const connectRagBtn = document.getElementById("connectRagBtn");
const signInRagBtn = document.getElementById("signInRagBtn");
const signOutRagBtn = document.getElementById("signOutRagBtn");
const toggleTokenBtn = document.getElementById("toggleTokenBtn");
const tokenBox = document.getElementById("tokenBox");
const collectionSelect = document.getElementById("collectionSelect");
const newCollectionNameEl = document.getElementById("newCollectionName");
const createCollectionBtn = document.getElementById("createCollectionBtn");
const ragStatusEl = document.getElementById("ragStatus");

const askInput = document.getElementById("askInput");
const askBtn = document.getElementById("askBtn");
const askAnswerEl = document.getElementById("askAnswer");

toggleTokenBtn.addEventListener("click", () => {
  tokenBox.style.display = tokenBox.style.display === "none" ? "block" : "none";
});

signInRagBtn.addEventListener("click", () => {
  const frontendUrl = ragFrontendUrlEl.value.trim().replace(/\/+$/, "");
  chrome.storage.local.set({ ragFrontendUrl: frontendUrl });
  chrome.tabs.create({ url: `${frontendUrl}/login` });
});

signOutRagBtn.addEventListener("click", async () => {
  await chrome.storage.local.remove(["ragToken", "ragRefreshToken", "ragCollectionId"]);
  ragTokenEl.value = "";
  collectionSelect.innerHTML = '<option value="">Default (No collection)</option>';
  ragStatusEl.textContent = "Signed out of RAG.";
});

// Priority 1: Check saved RAG session; Priority 2: Prompt Sign in to RAG
chrome.storage.local.get(["ragFrontendUrl", "ragUrl", "ragToken", "ragCollectionId"], (saved) => {
  if (saved.ragFrontendUrl) ragFrontendUrlEl.value = saved.ragFrontendUrl;
  if (saved.ragUrl) ragUrlEl.value = saved.ragUrl;
  if (saved.ragToken) {
    ragTokenEl.value = saved.ragToken;
    loadRagCollections(saved.ragCollectionId);
  } else {
    ragStatusEl.textContent = "Not signed in to RAG. Click 'Sign in to RAG' to log in.";
  }
});

async function refreshRagToken() {
  const baseUrl = ragUrlEl.value.trim().replace(/\/+$/, "");
  const { ragRefreshToken } = await chrome.storage.local.get("ragRefreshToken");
  if (!ragRefreshToken) return null;
  const res = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refresh_token: ragRefreshToken }),
  });
  if (!res.ok) return null;
  const data = await res.json();
  ragTokenEl.value = data.access_token;
  await chrome.storage.local.set({
    ragToken: data.access_token,
    ...(data.refresh_token ? { ragRefreshToken: data.refresh_token } : {}),
  });
  return data.access_token;
}

async function syncFromOpenRagTab() {
  const tabs = await chrome.tabs.query({ url: ["http://localhost:3000/*", "http://127.0.0.1:3000/*"] });
  for (const tab of tabs) {
    try {
      const res = await chrome.tabs.sendMessage(tab.id, { type: "SYNC_RAG_SESSION" });
      if (res?.ragToken) {
        ragTokenEl.value = res.ragToken;
        return res.ragToken;
      }
    } catch {
      // Tab may not have content script loaded yet
    }
  }
  return null;
}

async function ragFetch(path, options = {}) {
  const baseUrl = ragUrlEl.value.trim().replace(/\/+$/, "");
  let token = ragTokenEl.value.trim();
  const makeReq = (t) =>
    fetch(`${baseUrl}${path}`, {
      ...options,
      headers: { ...(options.headers || {}), Authorization: `Bearer ${t}` },
    });
  let res = await makeReq(token);
  if (res.status === 401) {
    const syncedToken = await syncFromOpenRagTab();
    if (syncedToken && syncedToken !== token) {
      res = await makeReq(syncedToken);
    }
    if (res.status === 401) {
      const newToken = await refreshRagToken();
      if (newToken) res = await makeReq(newToken);
    }
  }
  return res;
}

async function loadRagCollections(preselectId = "") {
  const baseUrl = ragUrlEl.value.trim().replace(/\/+$/, "");
  const token = ragTokenEl.value.trim();
  if (!token) {
    ragStatusEl.textContent = "Not logged in to RAG (enter a Bearer token).";
    return;
  }
  await chrome.storage.local.set({
    ragFrontendUrl: ragFrontendUrlEl.value.trim().replace(/\/+$/, ""),
    ragUrl: baseUrl,
    ragToken: token,
  });
  ragStatusEl.textContent = "Connecting to RAG...";
  try {
    const res = await ragFetch("/api/v1/collections");
    if (res.status === 401 || res.status === 403) {
      throw new Error("RAG session expired. Please click 'Sign in to RAG'.");
    }
    if (!res.ok) throw new Error(`RAG error (${res.status})`);
    const collections = await res.json();
    collectionSelect.innerHTML = '<option value="">Default (No collection)</option>';
    for (const c of collections) {
      const opt = document.createElement("option");
      opt.value = c.id;
      opt.textContent = c.name;
      if (c.id === preselectId) opt.selected = true;
      collectionSelect.appendChild(opt);
    }
    ragStatusEl.textContent = `Connected (${collections.length} collection(s)).`;
    return collections;
  } catch (err) {
    ragStatusEl.textContent = err.message;
    return [];
  }
}

connectRagBtn.addEventListener("click", () => loadRagCollections());
collectionSelect.addEventListener("change", () => {
  chrome.storage.local.set({ ragCollectionId: collectionSelect.value });
});

async function createCollection(name) {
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

createCollectionBtn.addEventListener("click", async () => {
  const name = newCollectionNameEl.value.trim();
  if (!name || !ragTokenEl.value.trim()) {
    ragStatusEl.textContent = "Enter both a RAG token and a collection name.";
    return;
  }
  try {
    const created = await createCollection(name);
    newCollectionNameEl.value = "";
    await chrome.storage.local.set({ ragCollectionId: created.id });
    await loadRagCollections(created.id);
  } catch (err) {
    ragStatusEl.textContent = err.message;
  }
});

askBtn.addEventListener("click", async () => {
  const query = askInput.value.trim();
  if (!query || !ragTokenEl.value.trim()) {
    ragStatusEl.textContent = "Sign in to RAG and enter a question.";
    return;
  }
  askAnswerEl.style.display = "block";
  askAnswerEl.textContent = "Thinking...";
  try {
    const body = { question: query };
    if (collectionSelect.value) body.collection_id = collectionSelect.value;
    const res = await ragFetch("/api/v1/chat/ask", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || `Ask failed (${res.status})`);
    }
    const data = await res.json();
    askAnswerEl.textContent = data.answer || JSON.stringify(data);
  } catch (err) {
    askAnswerEl.textContent = err.message;
  }
});

async function uploadPdfItem(item, collectionId) {
  let pdfRes = await fetch(item.url, { credentials: "include" });
  if (!pdfRes.ok) throw new Error(`Moodle fetch failed (${pdfRes.status})`);

  const contentType = pdfRes.headers.get("content-type") || "";
  if (contentType.includes("text/html")) {
    const html = await pdfRes.text();
    const doc = new DOMParser().parseFromString(html, "text/html");
    const pluginLink = doc.querySelector('a[href*="pluginfile.php"], iframe[src*="pluginfile.php"], object[data*="pluginfile.php"]');
    const directUrl = pluginLink?.href || pluginLink?.src || pluginLink?.data;
    if (!directUrl) {
      throw new Error("Could not find a direct PDF link on the Moodle resource page.");
    }
    pdfRes = await fetch(directUrl, { credentials: "include" });
    if (!pdfRes.ok) throw new Error(`Moodle PDF fetch failed (${pdfRes.status})`);
  }

  const blob = await pdfRes.blob();
  const baseName = item.title.replace(/[\\/:*?"<>|]/g, "_");
  const urlPath = new URL(pdfRes.url || item.url).pathname;
  const urlExt = urlPath.match(/\.([a-zA-Z0-9]{2,5})$/)?.[1]?.toLowerCase();
  const mimeExtMap = {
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
  const finalMime = (pdfRes.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  const ext = urlExt || mimeExtMap[finalMime] || "pdf";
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

async function sendPdfToRag(item, btn) {
  if (!ragTokenEl.value.trim()) {
    ragStatusEl.textContent = "Sign in to RAG first.";
    return;
  }
  btn.disabled = true;
  btn.textContent = "Sending...";
  try {
    btn.textContent = await uploadPdfItem(item, collectionSelect.value);
  } catch (err) {
    btn.textContent = "Retry";
    btn.title = err.message;
    btn.disabled = false;
    ragStatusEl.textContent = err.message;
    statusEl.textContent = err.message;
  }
}

async function getMoodleSessionFromActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.url?.startsWith("http")) {
    throw new Error("Please switch to an open Moodle tab first.");
  }
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    world: "MAIN",
    func: () => {
      const wwwroot = window.M?.cfg?.wwwroot || null;
      let sesskey = window.M?.cfg?.sesskey || null;
      if (!sesskey) sesskey = document.querySelector('input[name="sesskey"]')?.value || null;
      if (!sesskey) {
        const match = document.querySelector('a[href*="sesskey="]')?.href.match(/sesskey=([^&]+)/);
        if (match) sesskey = match[1];
      }
      return { sesskey, wwwroot };
    },
  });
  if (!result?.sesskey) {
    throw new Error("Could not read Moodle sesskey. Make sure you are on a logged-in Moodle tab.");
  }
  moodleBase = result.wwwroot || new URL(tab.url).origin;
  return result.sesskey;
}

async function fetchEnrolledCourses(sesskey) {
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

async function fetchCourseResources(courseId) {
  const res = await fetch(`${moodleBase}/course/resources.php?id=${courseId}`, {
    credentials: "include",
  });
  const html = await res.text();
  const doc = new DOMParser().parseFromString(html, "text/html");
  const links = [...doc.querySelectorAll('a[href*="/mod/resource/view.php"]')];
  return links.map((a) => ({
    title: a.textContent.trim(),
    url: a.href,
  }));
}

async function syncCourseToRag(course, syncBtn) {
  if (!ragTokenEl.value.trim()) {
    ragStatusEl.textContent = "Sign in to RAG first.";
    return;
  }
  syncBtn.disabled = true;
  syncBtn.textContent = "Fetching PDFs...";
  try {
    const items = await fetchCourseResources(course.id);
    if (!items.length) {
      syncBtn.textContent = "No PDFs";
      return;
    }
    const targetName = (course.shortname || course.fullname).trim();
    const collections = await loadRagCollections();
    let col = collections.find((c) => c.name === targetName);
    if (!col) col = await createCollection(targetName);
    await loadRagCollections(col.id);

    for (let i = 0; i < items.length; i++) {
      syncBtn.textContent = `Syncing ${i + 1}/${items.length}...`;
      await uploadPdfItem(items[i], col.id);
    }
    syncBtn.textContent = `Synced ${items.length} ✓`;
  } catch (err) {
    syncBtn.textContent = "Sync Failed";
    syncBtn.disabled = false;
    ragStatusEl.textContent = err.message;
  }
}

loadBtn.addEventListener("click", async () => {
  coursesEl.innerHTML = "";
  statusEl.textContent = "Reading Moodle session and loading courses...";
  try {
    const sesskey = await getMoodleSessionFromActiveTab();
    const courses = await fetchEnrolledCourses(sesskey);
    statusEl.textContent = `Found ${courses.length} course(s) on ${moodleBase}.`;

    for (const course of courses) {
      const card = document.createElement("div");
      card.className = "course";
      card.innerHTML = `
        <div class="course-title">${course.fullname}</div>
        <div class="row">
          <button class="load-res-btn">Load PDFs</button>
          <button class="sync-btn">Sync All to RAG</button>
        </div>
        <ul class="pdf-list"></ul>
      `;
      const btn = card.querySelector(".load-res-btn");
      const syncBtn = card.querySelector(".sync-btn");
      const list = card.querySelector("ul");

      syncBtn.addEventListener("click", () => syncCourseToRag(course, syncBtn));

      btn.addEventListener("click", async () => {
        btn.disabled = true;
        btn.textContent = "Loading...";
        const items = await fetchCourseResources(course.id);
        list.innerHTML = "";
        if (!items.length) {
          list.innerHTML = "<li>No resource links found.</li>";
        } else {
          for (const item of items) {
            const li = document.createElement("li");
            li.className = "pdf-item";
            li.innerHTML = `<a href="${item.url}" target="_blank" title="${item.title}">${item.title}</a>`;
            const sendBtn = document.createElement("button");
            sendBtn.className = "send-btn";
            sendBtn.textContent = "Send to RAG";
            sendBtn.addEventListener("click", () => sendPdfToRag(item, sendBtn));
            li.appendChild(sendBtn);
            list.appendChild(li);
          }
        }
        btn.remove();
      });
      coursesEl.appendChild(card);
    }
  } catch (err) {
    statusEl.textContent = err.message;
  }
});
