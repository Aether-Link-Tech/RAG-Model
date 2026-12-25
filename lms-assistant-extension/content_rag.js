window.addEventListener("message", (event) => {
  if (event.source !== window) return;
  if (event.data?.type === "RAG_AUTH_TOKEN" && event.data.token) {
    chrome.storage.local.set({
      ragToken: event.data.token,
      ...(event.data.refreshToken ? { ragRefreshToken: event.data.refreshToken } : {}),
    });
  }
});
