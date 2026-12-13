const SESSION_KEY = "bhwCharmGuidedHandoffV2";
const SESSION_TTL_MS = 30 * 60 * 1000;
const CHARM_TAB_PATTERNS = ["https://*.charmhealth.com/*", "https://*.charmtracker.com/*"];
const BHW_TAB_PATTERNS = [
  "https://crewhq.bhwmedical.org/provider/workflow*",
  "https://bhwcrewos.netlify.app/provider/workflow*",
  "https://rcm.bhwmedical.org/provider/workflow*",
];
const CHARM_LAUNCH_URL = "https://ehr2.charmtracker.com/ehr/";

function clean(value) {
  return String(value ?? "").trim();
}

function validatePacket(packet) {
  if (packet?.schema !== "bhw-charm-draft/v2") return "This is not a guided BHW Charm packet.";
  if (packet?.approved !== true) return "Provider approval is missing.";
  if (!clean(packet?.handoffId) || !clean(packet?.encounterId)) return "The handoff or encounter ID is missing.";
  if (!clean(packet?.charmPatientId) || !clean(packet?.dateOfService) || !clean(packet?.provider)) {
    return "Exact Charm Patient Record ID, date of service, and provider are required.";
  }
  if (!clean(packet?.note) || !Array.isArray(packet?.codes) || !packet.codes.length) {
    return "The approved note and at least one CPT/HCPCS code are required.";
  }
  return "";
}

async function readSession() {
  const value = (await chrome.storage.session.get(SESSION_KEY))[SESSION_KEY] || null;
  if (!value) return null;
  if (Number(value.expiresAt || 0) <= Date.now()) {
    await chrome.storage.session.remove(SESSION_KEY);
    return null;
  }
  return value;
}

async function writeSession(session) {
  const next = { ...session, updatedAt: new Date().toISOString(), expiresAt: Date.now() + SESSION_TTL_MS };
  await chrome.storage.session.set({ [SESSION_KEY]: next });
  return next;
}

function sessionSummary(session) {
  if (!session) return null;
  return {
    handoffId: session.handoffId,
    encounterId: session.encounterId,
    phase: session.phase,
    message: session.message,
    charmTabId: session.charmTabId,
    createdAt: session.createdAt,
    completedAt: session.completedAt || "",
    match: session.packet?.match || session.match || null,
    codes: session.packet?.codes || session.codes || [],
    diagnoses: session.packet?.diagnoses || session.diagnoses || [],
  };
}

async function notifyCharm(session) {
  if (!session?.charmTabId) return;
  try {
    await chrome.tabs.sendMessage(session.charmTabId, { type: "BHW_CHARM_RESUME", handoffId: session.handoffId });
  } catch {
    // The content script will request the session after the tab finishes loading.
  }
}

async function notifyBhw(session) {
  const message = {
    type: "BHW_CHARM_HANDOFF_COMPLETE",
    handoffId: session.handoffId,
    encounterId: session.encounterId,
  };
  const targets = [];
  if (session.bhwTabId) targets.push({ id: session.bhwTabId });
  if (!targets.length) targets.push(...await chrome.tabs.query({ url: BHW_TAB_PATTERNS }));
  await Promise.allSettled(targets.map((tab) => chrome.tabs.sendMessage(tab.id, message)));
}

async function startHandoff(message, sender) {
  const packet = message.packet;
  const error = validatePacket(packet);
  if (error) return { ok: false, error };
  const available = (await chrome.tabs.query({ url: CHARM_TAB_PATTERNS }))
    .filter((tab) => Number.isInteger(tab.id))
    .sort((left, right) => Number(right.active) - Number(left.active) || Number(right.lastAccessed || 0) - Number(left.lastAccessed || 0));
  let target = available[0] || null;
  let openedCharm = false;
  if (!target) {
    target = await chrome.tabs.create({ url: CHARM_LAUNCH_URL, active: true });
    openedCharm = true;
  } else {
    await chrome.tabs.update(target.id, { active: true });
    if (Number.isInteger(target.windowId)) await chrome.windows.update(target.windowId, { focused: true });
  }
  const session = await writeSession({
    handoffId: clean(packet.handoffId),
    encounterId: clean(packet.encounterId),
    phase: "locating_exact_encounter",
    message: "Locating the exact Charm patient and encounter.",
    packet,
    bhwTabId: sender.tab?.id || null,
    charmTabId: target.id,
    createdAt: new Date().toISOString(),
  });
  await notifyCharm(session);
  return { ok: true, openedCharm, charmTabId: target.id, phase: session.phase };
}

async function handleMessage(message, sender) {
  if (message?.type === "BHW_CHARM_HANDOFF_START") return startHandoff(message, sender);
  if (message?.type === "BHW_CHARM_SESSION_GET") {
    const session = await readSession();
    if (!session) return { ok: true, session: null };
    if (sender.tab?.url && /charm(?:health|tracker)\.com/i.test(sender.tab.url) && session.charmTabId !== sender.tab.id) {
      return { ok: true, session: null };
    }
    return { ok: true, session: message.includePacket ? session : sessionSummary(session) };
  }
  if (message?.type === "BHW_CHARM_PAGE_READY") {
    const session = await readSession();
    if (session?.phase === "complete") await notifyBhw(session);
    return { ok: true, session: sessionSummary(session) };
  }
  if (message?.type === "BHW_CHARM_STATUS") {
    const session = await readSession();
    if (!session || session.handoffId !== clean(message.handoffId) || session.charmTabId !== sender.tab?.id) {
      return { ok: false, error: "The guided handoff session no longer matches this Charm tab." };
    }
    const updated = await writeSession({
      ...session,
      phase: clean(message.phase) || session.phase,
      message: clean(message.message) || session.message,
    });
    return { ok: true, session: sessionSummary(updated) };
  }
  if (message?.type === "BHW_CHARM_UNSIGNED_SAVE_VERIFIED") {
    const session = await readSession();
    const proof = message.proof || {};
    if (!session || session.handoffId !== clean(message.handoffId) || session.charmTabId !== sender.tab?.id) {
      return { ok: false, error: "The verified save does not match the active guided handoff." };
    }
    if (proof.verified !== true || !clean(proof.savedEvidence)) {
      return { ok: false, error: "Charm did not provide visible save confirmation." };
    }
    const completed = await writeSession({
      handoffId: session.handoffId,
      encounterId: session.encounterId,
      phase: "complete",
      message: "Charm confirmed the unsigned draft save.",
      bhwTabId: session.bhwTabId,
      charmTabId: session.charmTabId,
      createdAt: session.createdAt,
      completedAt: new Date().toISOString(),
    });
    await notifyBhw(completed);
    return { ok: true, session: sessionSummary(completed) };
  }
  return null;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender).then(sendResponse).catch((error) => {
    sendResponse({ ok: false, error: error?.message || "The guided Charm handoff failed." });
  });
  return true;
});

chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (changeInfo.status !== "complete" || !/https:\/\/[^/]*charm(?:health|tracker)\.com\//i.test(tab?.url || "")) return;
  readSession().then((session) => {
    if (session?.charmTabId === tab.id && session.phase !== "complete") return notifyCharm(session);
    return null;
  }).catch(() => {});
});

