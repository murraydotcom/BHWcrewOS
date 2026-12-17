const packetInput = document.getElementById("packet");
const matched = document.getElementById("matched");
const fill = document.getElementById("fill");
const save = document.getElementById("save");
const status = document.getElementById("status");
const guidedStatus = document.getElementById("guidedStatus");
let parsedPacket = null;
let fieldsFilled = false;
let saveDetected = false;

function setStatus(message) {
  status.textContent = message;
}

function validatePacket() {
  try {
    const value = JSON.parse(packetInput.value);
    if (!["bhw-charm-draft/v1", "bhw-charm-draft/v2"].includes(value?.schema)) throw new Error("This is not a BHW Charm draft packet.");
    if (value?.approved !== true) throw new Error("Provider approval is missing.");
    if (!String(value?.note || "").trim()) throw new Error("The approved note is empty.");
    if (value.schema === "bhw-charm-draft/v2" && (!String(value.charmPatientId || "").trim() || !String(value.dateOfService || "").trim() || !String(value.provider || "").trim())) {
      throw new Error("The guided packet is missing its exact Charm patient, date, or provider match fields.");
    }
    parsedPacket = value;
    setStatus(`Approved packet ready\nCharm Patient Record ID: ${value.charmPatientId || "manual match required"}\nEncounter: ${value.encounterId}\nDate of service: ${value.dateOfService || "manual match required"}\nProvider: ${value.provider || "manual match required"}\nCPT/HCPCS: ${(value.codes || []).join(", ") || "None"}\nICD-10-CM: ${(value.diagnoses || []).join(", ") || "None"}`);
  } catch (error) {
    parsedPacket = null;
    setStatus(error.message || "Paste a valid approved packet.");
  }
  fill.disabled = !(parsedPacket && matched.checked);
  save.disabled = !(parsedPacket && matched.checked && fieldsFilled && saveDetected);
  return parsedPacket;
}

function resetFilledState() {
  fieldsFilled = false;
  saveDetected = false;
  save.disabled = true;
}

async function currentTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0];
}

async function send(message) {
  const tab = await currentTab();
  if (!tab?.id || !/^https:\/\/[^/]*charm(health|tracker)\.com\//i.test(tab.url || "")) {
    throw new Error("Open the correct CharmHealth encounter in this same browser window first.");
  }
  return chrome.tabs.sendMessage(tab.id, message);
}

async function refreshGuidedStatus() {
  try {
    const response = await chrome.runtime.sendMessage({ type: "BHW_CHARM_SESSION_GET" });
    const session = response?.session;
    if (!session) {
      guidedStatus.textContent = "No active guided handoff. Start from the Charm handoff section in BHW 24-Hour Documentation.";
      return;
    }
    const match = session.match || {};
    guidedStatus.textContent = `Guided handoff: ${String(session.phase || "active").replaceAll("_", " ")}\nPatient Record ID: ${match.charmPatientId || "—"}\nEncounter: ${session.encounterId || "—"}\n${session.message || "The bridge is waiting for the exact Charm page."}`;
  } catch (error) {
    guidedStatus.textContent = error?.message || "The guided bridge status is unavailable.";
  }
}

document.getElementById("paste").addEventListener("click", async () => {
  try {
    resetFilledState();
    packetInput.value = await navigator.clipboard.readText();
    validatePacket();
  } catch {
    setStatus("Clipboard access was blocked. Click inside the packet box and press Ctrl+V.");
  }
});

packetInput.addEventListener("input", () => { resetFilledState(); validatePacket(); });
matched.addEventListener("change", () => {
  fieldsFilled = false;
  save.disabled = true;
  validatePacket();
});

document.getElementById("scan").addEventListener("click", async () => {
  if (!validatePacket()) return;
  try {
    const result = await send({ type: "BHW_CHARM_SCAN" });
    saveDetected = Boolean(result?.draftSave?.found);
    setStatus(`Charm chart detected\nNote field: ${result?.note?.label || "not found"}\nCPT/HCPCS field: ${result?.codes?.label || "not found"}\nICD-10-CM field: ${result?.diagnoses?.label || "not found"}\nUnsigned save control: ${result?.draftSave?.label || "not safely identified"}${result?.draftSave?.error ? `\n${result.draftSave.error}` : ""}\n\nNothing has been entered.`);
    validatePacket();
  } catch (error) {
    setStatus(error.message || "Could not inspect this CharmHealth page.");
  }
});

fill.addEventListener("click", async () => {
  if (!validatePacket() || !matched.checked) return;
  fill.disabled = true;
  try {
    const result = await send({ type: "BHW_CHARM_FILL", packet: parsedPacket });
    if (!result?.ok) throw new Error(result?.error || "No draft fields were changed.");
    fieldsFilled = true;
    setStatus(`Draft fields filled for encounter ${parsedPacket.encounterId}.\n\n${result.changes.join("\n")}\n\nReview every field in CharmHealth. When correct, use Save unsigned Charm draft. The bridge will never sign the chart.`);
  } catch (error) {
    setStatus(error.message || "Draft entry failed.");
  } finally {
    fill.disabled = !(parsedPacket && matched.checked);
    save.disabled = !(parsedPacket && matched.checked && fieldsFilled && saveDetected);
  }
});

save.addEventListener("click", async () => {
  if (!validatePacket() || !matched.checked || !fieldsFilled || !saveDetected) return;
  const confirmed = window.confirm("Save these reviewed fields to the currently open CharmHealth encounter as an unsigned draft? This will not sign, submit, prescribe, or file the chart for review.");
  if (!confirmed) return;
  save.disabled = true;
  try {
    const result = await send({ type: "BHW_CHARM_SAVE_DRAFT" });
    if (!result?.ok) throw new Error(result?.error || "The unsigned draft was not saved.");
    fieldsFilled = false;
    setStatus(`${result.message}\n\nThis bridge did not sign, submit, prescribe, or file the chart for review. After confirming the chart is Unsigned, return to BHW and choose Confirm Charm draft saved.`);
  } catch (error) {
    setStatus(error.message || "The unsigned draft was not saved.");
  } finally {
    save.disabled = !(parsedPacket && matched.checked && fieldsFilled && saveDetected);
  }
});

refreshGuidedStatus();
