const LMS_BASE = "https://lms3.final.edu.tr/LMS";

const statusEl = document.getElementById("status");
const coursesEl = document.getElementById("courses");
const loadBtn = document.getElementById("loadBtn");

const ragUrlEl = document.getElementById("ragUrl");
const ragTokenEl = document.getElementById("ragToken");
const connectRagBtn = document.getElementById("connectRagBtn");
const signInRagBtn = document.getElementById("signInRagBtn");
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
  chrome.tabs.create({ url: "http://localhost:3000/login" });
});

// Priority 1: Check saved RAG session; Priority 2: Prompt Sign in to RAG
chrome.storage.local.get(["ragUrl", "ragToken", "ragCollectionId"], (saved) => {
  if (saved.ragUrl) ragUrlEl.value = saved.ragUrl;
  if (saved.ragToken) {
    ragTokenEl.value = saved.ragToken;
    loadRagCollections(saved.ragCollectionId);
  } else {
    ragStatusEl.textContent = "Not signed in to RAG. Click 'Sign in to RAG' to log in.";
  }
});

async function loadRagCollections(preselectId = "") {
  const baseUrl = ragUrlEl.value.trim().replace(/\/+$/, "");
  const token = ragTokenEl.value.trim();
  if (!token) {
    ragStatusEl.textContent = "Not logged in to RAG (enter a Bearer token).";
    return;
  }
  await chrome.storage.local.set({ ragUrl: baseUrl, ragToken: token });
  ragStatusEl.textContent = "Connecting to RAG...";
  try {
    const res = await fetch(`${baseUrl}/api/v1/collections`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.status === 401 || res.status === 403) {
      throw new Error("RAG token expired or invalid. Please log in again.");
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
  } catch (err) {
    ragStatusEl.textContent = err.message;
  }
}

connectRagBtn.addEventListener("click", () => loadRagCollections());
collectionSelect.addEventListener("change", () => {
  chrome.storage.local.set({ ragCollectionId: collectionSelect.value });
});

createCollectionBtn.addEventListener("click", async () => {
  const name = newCollectionNameEl.value.trim();
  const baseUrl = ragUrlEl.value.trim().replace(/\/+$/, "");
  const token = ragTokenEl.value.trim();
  if (!name || !token) {
    ragStatusEl.textContent = "Enter both a RAG token and a collection name.";
    return;
  }
  try {
    const res = await fetch(`${baseUrl}/api/v1/collections`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.detail || `Create failed (${res.status})`);
    }
    const created = await res.json();
    newCollectionNameEl.value = "";
    await chrome.storage.local.set({ ragCollectionId: created.id });
    await loadRagCollections(created.id);
  } catch (err) {
    ragStatusEl.textContent = err.message;
  }
});

askBtn.addEventListener("click", async () => {
  const query = askInput.value.trim();
  const baseUrl = ragUrlEl.value.trim().replace(/\/+$/, "");
  const token = ragTokenEl.value.trim();
  if (!query || !token) {
    ragStatusEl.textContent = "Enter a RAG token and a question.";
    return;
  }
  askAnswerEl.style.display = "block";
  askAnswerEl.textContent = "Thinking...";
  try {
    const body = { question: query };
    if (collectionSelect.value) body.collection_id = collectionSelect.value;
    const res = await fetch(`${baseUrl}/api/v1/chat/ask`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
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

async function sendPdfToRag(item, btn) {
  const baseUrl = ragUrlEl.value.trim().replace(/\/+$/, "");
  const token = ragTokenEl.value.trim();
  if (!token) {
    ragStatusEl.textContent = "Enter your RAG Bearer token first.";
    return;
  }
  btn.disabled = true;
  btn.textContent = "Sending...";
  try {
    const pdfRes = await fetch(item.url, { credentials: "include" });
    if (!pdfRes.ok) throw new Error(`Moodle fetch failed (${pdfRes.status})`);
    const blob = await pdfRes.blob();
    const filename = `${item.title.replace(/[\\/:*?"<>|]/g, "_")}.pdf`;

    const form = new FormData();
    form.append("file", blob, filename);
    form.append("visibility", "private");
    if (collectionSelect.value) {
      form.append("collection_id", collectionSelect.value);
    }

    const uploadRes = await fetch(`${baseUrl}/api/v1/documents`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    if (uploadRes.status === 409) {
      btn.textContent = "Duplicate";
      return;
    }
    if (uploadRes.status === 429) {
      throw new Error("Rate limit reached. Please wait a moment.");
    }
    if (!uploadRes.ok) {
      const errData = await uploadRes.json().catch(() => ({}));
      throw new Error(errData.detail || `Upload failed (${uploadRes.status})`);
    }
    btn.textContent = "Sent ✓";
  } catch (err) {
    btn.textContent = "Retry";
    btn.disabled = false;
    ragStatusEl.textContent = err.message;
  }
}

async function getSesskeyFromActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.url?.startsWith("https://lms3.final.edu.tr/")) {
    throw new Error("Please switch to an open lms3.final.edu.tr tab first.");
  }
  const [{ result }] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    world: "MAIN",
    func: () => {
      if (window.M?.cfg?.sesskey) return window.M.cfg.sesskey;
      const input = document.querySelector('input[name="sesskey"]');
      if (input?.value) return input.value;
      const link = document.querySelector('a[href*="sesskey="]');
      const match = link?.href.match(/sesskey=([^&]+)/);
      return match ? match[1] : null;
    },
  });
  if (!result) {
    throw new Error("Could not read sesskey. Make sure you are logged in.");
  }
  return result;
}

async function fetchEnrolledCourses(sesskey) {
  const url = `${LMS_BASE}/lib/ajax/service.php?sesskey=${encodeURIComponent(sesskey)}&info=core_course_get_enrolled_courses_by_timeline_classification`;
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
  const res = await fetch(`${LMS_BASE}/course/resources.php?id=${courseId}`, {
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

loadBtn.addEventListener("click", async () => {
  coursesEl.innerHTML = "";
  statusEl.textContent = "Reading session and loading courses...";
  try {
    const sesskey = await getSesskeyFromActiveTab();
    const courses = await fetchEnrolledCourses(sesskey);
    statusEl.textContent = `Found ${courses.length} course(s).`;

    for (const course of courses) {
      const card = document.createElement("div");
      card.className = "course";
      card.innerHTML = `
        <div class="course-title">${course.fullname}</div>
        <button data-id="${course.id}">Load PDFs / Resources</button>
        <ul class="pdf-list"></ul>
      `;
      const btn = card.querySelector("button");
      const list = card.querySelector("ul");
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
