import { CREW_SESSION_EXPIRED, createPatientRegistryClient } from "./patient-registry-client.mjs";

const BHW_ID = /^BHW\d{4}$/;
const TEST_PATIENT_ID = "BHW0000";

const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character]));

export function patientDisplayName(patient = {}) {
  const last = `${patient.legalLastName || ""}${patient.nameSuffix ? ` ${patient.nameSuffix}` : ""}`.trim();
  const first = String(patient.preferredName || patient.legalFirstName || "").trim();
  return [last, first].filter(Boolean).join(", ") || "Name not recorded";
}

function searchText(patient) {
  return [
    patient.bhwPatientId,
    patient.legalFirstName,
    patient.legalLastName,
    patient.nameSuffix,
    patient.preferredName,
    patient.dateOfBirth,
  ].join(" ").toLowerCase();
}

// Staff type part of a name (or an ID or birth date). Every word typed has to match.
export function matchPatients(patients, query, limit = 8) {
  const words = String(query || "").toLowerCase().split(/[\s,]+/).filter(Boolean);
  if (!words.length || words.join("").length < 2) return [];
  return (Array.isArray(patients) ? patients : [])
    .filter((patient) => BHW_ID.test(String(patient?.bhwPatientId || "")))
    .filter((patient) => {
      const text = searchText(patient);
      return words.every((word) => text.includes(word));
    })
    .sort((a, b) => patientDisplayName(a).localeCompare(patientDisplayName(b)))
    .slice(0, limit);
}

// The staff questionnaire page checks the patient against the Patient Registry and
// Health Core, and saves answers there, so in-office answers aren't kept in this browser.
export function questionnaireHref(bhwPatientId) {
  const id = String(bhwPatientId || "").trim().toUpperCase();
  if (!BHW_ID.test(id)) return "";
  return `nutrition-intelligence.html?patient=${encodeURIComponent(id)}`;
}

export function renderPatientMatches(matches, query) {
  if (!String(query || "").trim()) return "";
  if (!matches.length) return `<div class="hint">No patient matches that. Check the spelling, or search by BHW ID or birth date.</div>`;
  return `<ul class="finder-results">${matches.map((patient) => {
    const id = patient.bhwPatientId;
    const isTest = id === TEST_PATIENT_ID;
    const status = patient.patientStatus ? ` · ${esc(patient.patientStatus)}` : "";
    const studio = isTest
      ? `<button type="button" class="btn btn-secondary" data-studio-patient="${esc(id)}">Use the made-up answers</button>`
      : `<button type="button" class="btn btn-secondary" data-email-patient="${esc(id)}" data-patient-name="${esc(patientDisplayName(patient))}">Email the questionnaire</button>`;
    return `<li><div><b>${esc(patientDisplayName(patient))}</b><div class="hint">${esc(id)} · DOB ${esc(patient.dateOfBirth || "not recorded")}${status}</div></div><div class="btn-row"><button type="button" class="btn" data-build-plan="${esc(id)}">Build their nutrition plan</button><button type="button" class="btn btn-secondary" data-answers-file="${esc(id)}">Load answers from a file</button><a class="btn btn-secondary" href="${esc(questionnaireHref(id))}">Start the questionnaire</a>${studio}</div></li>`;
  }).join("")}</ul>`;
}

const LINK_LENGTHS = [[24, "24 hours"], [72, "72 hours"], [168, "7 days"]];

export function registryHref(bhwPatientId) {
  const id = String(bhwPatientId || "").trim().toUpperCase();
  return BHW_ID.test(id) ? `patient-registry.html?patient=${encodeURIComponent(id)}` : "patient-registry.html";
}

export function renderInvitePanel({ patientId, name, hours = 72, loading = false, preview = null, result = null, error = "", fix = "" }) {
  const lengths = LINK_LENGTHS.map(([value, text]) => `<option value="${value}"${value === hours ? " selected" : ""}>${text}</option>`).join("");
  const head = `<h3>Email the questionnaire to ${esc(name)} (${esc(patientId)})</h3>`;
  const fixButton = fix === "registry" ? `<a class="btn btn-secondary" href="${esc(registryHref(patientId))}">Open ${esc(patientId)}'s record</a>` : "";
  if (result) {
    const until = esc(new Date(result.invite?.expiresAt).toLocaleString());
    const warning = result.accessWarning ? `<div class="alert alert-warn">${esc(result.accessWarning)}</div><div class="btn-row">${result.fix === "registry" ? `<a class="btn btn-secondary" href="${esc(registryHref(patientId))}">Open ${esc(patientId)}'s record</a>` : ""}</div>` : "";
    const access = result.accessTurnedOn ? " Their mybhw.com access is on." : "";
    return `${head}<div class="alert alert-info">Sent to ${esc(result.recipient)} through Paubox. The link works until ${until}.${access}</div>${warning}`;
  }
  const errorBox = error ? `<div class="alert alert-danger">${esc(error)}</div>` : "";
  const controls = `<label for="finder-invite-hours">Link works for</label><select id="finder-invite-hours">${lengths}</select>`;
  const close = `<button type="button" class="btn btn-secondary" data-invite-close>Cancel</button>`;
  if (!preview) {
    const waiting = loading ? `<div class="hint">Getting the email ready…</div>` : "";
    const retry = loading ? "" : `<button type="button" class="btn" data-invite-preview>Try again</button>`;
    return `${head}${waiting}${errorBox}<div class="btn-row">${fixButton}${retry}${close}</div>`;
  }
  const text = preview.pauboxPayload?.data?.message?.content?.["text/plain"] || "";
  const note = preview.reason && !/^Preview only/.test(preview.reason) ? `<div class="alert alert-warn">${esc(preview.reason)}</div>` : "";
  const accessNote = preview.accessNote ? `<div class="hint">${esc(preview.accessNote)}</div>` : "";
  return `${head}<div class="hint">To: <b>${esc(preview.recipient)}</b> (from the Patient Registry)</div>${accessNote}${controls}<details><summary>See the email</summary><pre class="finder-email">${esc(text)}</pre></details>${note}${errorBox}<div class="btn-row">${fixButton}<button type="button" class="btn" data-invite-send>Send to ${esc(preview.recipient)}</button>${close}</div>`;
}

async function inviteRequest(body, fetchImpl = fetch, storage = globalThis.sessionStorage) {
  const token = storage?.getItem("crewos_token") || "";
  const response = await fetchImpl("/.netlify/functions/nutrition-invite", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error || `The invite service answered ${response.status}.`), { fix: data.fix || "" });
  return data;
}

export function mountNutritionPatientFinder({ root = document, clientFactory = createPatientRegistryClient, onUseInStudio, onBuildPlan, onAnswersFile, fetchImpl = (...args) => fetch(...args) } = {}) {
  const input = root.getElementById("finder-search");
  const results = root.getElementById("finder-results");
  const status = root.getElementById("finder-status");
  if (!input || !results) return null;

  let patients = null;
  let loading = null;

  async function load() {
    if (patients) return patients;
    if (!loading) {
      if (status) status.textContent = "Loading the Patient Registry…";
      loading = (async () => {
        const client = await clientFactory();
        patients = await client.listPatients();
        if (status) status.textContent = "";
        return patients;
      })().catch((error) => {
        loading = null;
        if (status) {
          status.textContent = error?.code === CREW_SESSION_EXPIRED
            ? "Your CrewHQ sign-in ended. Sign in again in this tab to search patients."
            : "The Patient Registry didn't load. Try again in a moment.";
        }
        throw error;
      });
    }
    return loading;
  }

  async function update() {
    const query = input.value;
    try {
      const list = await load();
      if (input.value !== query) return;
      results.innerHTML = renderPatientMatches(matchPatients(list, query), query);
    } catch {
      results.innerHTML = "";
    }
  }

  input.addEventListener("focus", () => { void load().catch(() => {}); });
  input.addEventListener("input", () => { void update(); });
  const invitePanel = root.getElementById("finder-invite");
  let invite = null;
  const drawInvite = () => {
    if (!invitePanel) return;
    invitePanel.hidden = !invite;
    invitePanel.innerHTML = invite ? renderInvitePanel(invite) : "";
  };
  const chosenHours = () => Number(root.getElementById("finder-invite-hours")?.value || invite?.hours || 72);

  results.addEventListener("click", (event) => {
    const studioButton = event.target.closest?.("[data-studio-patient]");
    if (studioButton) {
      onUseInStudio?.(studioButton.getAttribute("data-studio-patient"));
      return;
    }
    const planButton = event.target.closest?.("[data-build-plan]");
    if (planButton) {
      const id = planButton.getAttribute("data-build-plan");
      const record = (patients || []).find((patient) => patient.bhwPatientId === id);
      if (record) void onBuildPlan?.(id, record, (text) => { if (status) status.textContent = text; });
      return;
    }
    const fileButton = event.target.closest?.("[data-answers-file]");
    if (fileButton) {
      const id = fileButton.getAttribute("data-answers-file");
      const record = (patients || []).find((patient) => patient.bhwPatientId === id);
      const picker = Object.assign(root.createElement("input"), { type: "file", accept: ".json,application/json" });
      picker.addEventListener("change", () => { if (record && picker.files[0]) void onAnswersFile?.(id, record, (text) => { if (status) status.textContent = text; }, picker.files[0]); });
      picker.click();
      return;
    }
    const emailButton = event.target.closest?.("[data-email-patient]");
    if (!emailButton) return;
    invite = { patientId: emailButton.getAttribute("data-email-patient"), name: emailButton.getAttribute("data-patient-name") || "", hours: 72 };
    void fetchPreview(72);
    invitePanel?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  });

  // Tapping "Email the questionnaire" gets the email ready at once, so staff
  // see the address on file and send with one more tap.
  async function fetchPreview(hours) {
    if (!invite) return;
    const patientId = invite.patientId;
    invite = { ...invite, hours, loading: true, preview: null, error: "", fix: "" };
    drawInvite();
    try {
      const preview = await inviteRequest({ action: "create", patientId, hours, send: false }, fetchImpl);
      if (invite?.patientId !== patientId) return;
      invite = { ...invite, loading: false, preview };
    } catch (error) {
      if (invite?.patientId !== patientId) return;
      invite = { ...invite, loading: false, error: error.message || "The email couldn't be prepared.", fix: error.fix || "" };
    }
    drawInvite();
  }

  invitePanel?.addEventListener("change", (event) => {
    if (invite && event.target?.id === "finder-invite-hours") void fetchPreview(chosenHours());
  });

  invitePanel?.addEventListener("click", async (event) => {
    if (!invite) return;
    if (event.target.closest?.("[data-invite-close]")) {
      invite = null;
      drawInvite();
      return;
    }
    if (event.target.closest?.("[data-invite-preview]")) {
      void fetchPreview(invite.hours || 72);
      return;
    }
    const sending = event.target.closest?.("[data-invite-send]");
    if (!sending || !invite.preview) return;
    sending.disabled = true;
    sending.textContent = "Sending…";
    try {
      const result = await inviteRequest({ action: "create", patientId: invite.patientId, hours: invite.hours, send: true, confirmRecipient: invite.preview.recipient }, fetchImpl);
      invite = result.sent ? { ...invite, result, error: "", fix: "" } : { ...invite, preview: { ...invite.preview, reason: result.reason }, error: "" };
    } catch (error) {
      invite = { ...invite, error: error.message || "The invite couldn't be completed.", fix: error.fix || "" };
    }
    drawInvite();
  });

  return { load, update };
}
