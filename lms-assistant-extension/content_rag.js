function syncFromSessionStorage() {
  try {
    const raw = sessionStorage.getItem("aether.session");
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed?.token) return null;
    const payload = {
      ragToken: parsed.token,
      ...(parsed.refreshToken ? { ragRefreshToken: parsed.refreshToken } : {}),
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
    });
  }
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "SYNC_RAG_SESSION") {
    const synced = syncFromSessionStorage();
    sendResponse(synced || {});
  }
});
