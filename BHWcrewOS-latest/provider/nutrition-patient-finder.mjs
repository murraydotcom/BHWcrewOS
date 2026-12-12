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
      ? `<button type="button" class="btn btn-secondary" data-studio-patient="${esc(id)}">Use in this studio</button>`
      : "";
    return `<li><div><b>${esc(patientDisplayName(patient))}</b><div class="hint">${esc(id)} · DOB ${esc(patient.dateOfBirth || "not recorded")}${status}</div></div><div class="btn-row"><a class="btn" href="${esc(questionnaireHref(id))}">Start the questionnaire</a>${studio}</div></li>`;
  }).join("")}</ul>`;
}

export function mountNutritionPatientFinder({ root = document, clientFactory = createPatientRegistryClient, onUseInStudio } = {}) {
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
  results.addEventListener("click", (event) => {
    const button = event.target.closest?.("[data-studio-patient]");
    if (!button) return;
    onUseInStudio?.(button.getAttribute("data-studio-patient"));
  });

  return { load, update };
}
