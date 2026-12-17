(function () {
  const PAGE_SOURCES = new Set(["bhw-crewhq", "bhw-rcm-platform"]);
  const BRIDGE_SOURCE = "bhw-charm-bridge";

  function post(type, detail = {}) {
    window.postMessage({ source: BRIDGE_SOURCE, type, ...detail }, location.origin);
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const message = event.data;
    if (!PAGE_SOURCES.has(message?.source) || message?.type !== "BHW_CHARM_HANDOFF_START") return;
    chrome.runtime.sendMessage({ type: "BHW_CHARM_HANDOFF_START", packet: message.packet }, (response) => {
      const error = chrome.runtime.lastError?.message;
      post("BHW_CHARM_HANDOFF_ACK", {
        requestId: message.requestId,
        ok: Boolean(response?.ok) && !error,
        error: error || response?.error || "",
        openedCharm: Boolean(response?.openedCharm),
        charmTabId: response?.charmTabId || null,
      });
    });
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type !== "BHW_CHARM_HANDOFF_COMPLETE") return;
    post("BHW_CHARM_HANDOFF_COMPLETE", {
      handoffId: message.handoffId,
      encounterId: message.encounterId,
    });
  });

  chrome.runtime.sendMessage({ type: "BHW_CHARM_PAGE_READY" }, (response) => {
    if (chrome.runtime.lastError || response?.session?.phase !== "complete") return;
    post("BHW_CHARM_HANDOFF_COMPLETE", {
      handoffId: response.session.handoffId,
      encounterId: response.session.encounterId,
    });
  });
})();

