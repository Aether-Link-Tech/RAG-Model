function syncFromSessionStorage() {
  try {
    const raw = sessionStorage.getItem("aether.session");
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.token) return null;
    const payload = {
      ragToken: parsed.token,
      ...(parsed.refreshToken ? { ragRefreshToken: parsed.refreshToken } : {}),
      ...(parsed.user ? { ragUser: parsed.user } : {}),
    };
    chrome.storage.local.set(payload);
    return payload;
  } catch {
    return null;
  }
}

syncFromSessionStorage();

window.addEventListener("message", (event) => {
  if (event.source !== window) return;
  if (event.data?.type === "RAG_AUTH_TOKEN" && event.data.token) {
    chrome.storage.local.set({
      ragToken: event.data.token,
      ...(event.data.refreshToken ? { ragRefreshToken: event.data.refreshToken } : {}),
      ...(event.data.user ? { ragUser: event.data.user } : {}),
    });
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "SYNC_RAG_SESSION") {
    const synced = syncFromSessionStorage();
    sendResponse(synced || {});
  } else if (msg?.type === "CLEAR_RAG_SESSION") {
    sessionStorage.removeItem("aether.session");
    sendResponse({ ok: true });
  }
});
