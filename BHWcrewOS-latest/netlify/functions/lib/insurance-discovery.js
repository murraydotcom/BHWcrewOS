// lib/insurance-discovery.js: Stedi insurance discovery for a new person at Front Desk.
//
// The same search as BHW RCM's Insurance Discovery (netlify/functions/stedi-discovery.js
// there), kept in the same place: the Cloud API's /v1/insurance-discovery. That record
// allows one paid search for a person, day and provider, whoever presses and however often.
//
// Discovery finds plans; it doesn't settle them. Stedi marks every match "review needed",
// ended plans included, and gives no billing order. So a plan found here is only shown.
// It reaches the patient's record through insurance-check.js, after staff say it is theirs.
// Source: https://www.stedi.com/docs/healthcare/insurance-discovery
const crypto = require("crypto");
const { cloudRequest, listCloudPatients, normalizeMedicareMbi } = require("./cloud-patients");

const DISCOVERY_URL = "https://healthcare.us.stedi.com/2024-04-01/insurance-discovery/check/v1";
const BHW_NPI = "1306511597";
const NEW_PERSON = /^TMP-\d{8}-\d{4}$/;
const CLOSED = /deceased|archived|converted/i;
const STUCK_MS = 170000; // Stedi answers within 120 seconds, or says it is still searching.
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const clean = (value, max = 160) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const norm = (value) => clean(value, 300).toLowerCase().replace(/[^a-z0-9]/g, "");
const isoDate = (value) => { const d = String(value || "").replace(/\D/g, "").slice(0, 8); return d.length === 8 ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}` : ""; };
const easternDay = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

// The chosen person, as the registry has them now, and the key their search is kept under.
async function searchFor(input, session) {
  const id = clean(input.patientId, 40).toUpperCase();
  if (!NEW_PERSON.test(id)) fail(400, "Insurance discovery here is for new patients. For someone with a BHW number, use Check insurance.");
  const matches = (await listCloudPatients(session)).filter((p) => String(p.bhwPatientId || "").toUpperCase() === id);
  if (matches.length !== 1) fail(404, "This patient isn't in the Patient Registry now. Look them up again.");
  const patient = matches[0];
  if (CLOSED.test(patient.patientStatus || patient.status || "")) fail(409, "This record is closed. Nothing was searched.");
  const first = patient.legalFirstName, last = patient.legalLastName, dob = patient.dateOfBirth || patient.dob;
  if (!first || !last || !isoDate(dob)) fail(400, "Add the patient's full name and birth date first.");
  return { patient, context: { bhwPatientId: id, dos: easternDay(), providerNpi: BHW_NPI, billingEntity: "bhw", first, last, dob } };
}

const store = async (session, body) => cloudRequest("/v1/insurance-discovery", { actor: session, method: "POST", body, signal: AbortSignal.timeout(8000) });

// Without the state Stedi asks only the large national payers, so Maryland plans are missed.
function searchRequest({ patient, context }, state) {
  const day = (value) => isoDate(value).replace(/-/g, ""), here = state === clean(patient.state, 2).toUpperCase(), sex = clean(patient.gender).toUpperCase()[0];
  const address = { ...(here && patient.address1 ? { address1: clean(patient.address1, 55) } : {}), ...(here && patient.city ? { city: clean(patient.city, 30) } : {}), state,
    ...(here && /^\d{5}(-?\d{4})?$/.test(patient.postalCode || "") ? { postalCode: patient.postalCode.replace("-", "") } : {}) };
  return { provider: { npi: context.providerNpi }, encounter: { beginningDateOfService: day(context.dos), endDateOfService: day(context.dos) },
    subscriber: { firstName: context.first, lastName: context.last, dateOfBirth: day(context.dob), ...(/[MF]/.test(sex || "") ? { gender: sex } : {}), address } };
}

/* ---- reading the answer --------------------------------------------------------- */

const codes = (row) => (Array.isArray(row?.serviceTypeCodes) ? row.serviceTypeCodes : []).map(String);
// The plan-level rows (service type 30) say whether the plan is active. One service, such
// as dental, can be listed as inactive on an active plan.
function planState(benefits, ends, dos) {
  if (ends && ends < dos) return "inactive";
  const rows = benefits.filter(Boolean), plan = rows.filter((b) => codes(b).includes("30") || !codes(b).length);
  for (const group of [plan, rows]) {
    if (group.some((b) => /^[1-5]$/.test(String(b.code)) || /^active coverage/i.test(b.name || ""))) return "active";
    if (group.some((b) => /^[678]$/.test(String(b.code)) || /inactive|terminated|not active/i.test(b.name || ""))) return "inactive";
  }
  return "unknown";
}
// Is this the person we asked about? The birth date decides; a name can be spelled another way.
function personMatch(item, context) {
  const has = (p) => p && (p.dateOfBirth || p.lastName), asked = isoDate(context.dob);
  const people = [item.dependent, ...(Array.isArray(item.dependents) ? item.dependents : []), item.subscriber].filter(has);
  if (!people.length) return "review";
  const starts = (a, b) => Boolean(a && b) && (a.startsWith(b) || b.startsWith(a));
  const same = people.map((p) => {
    const dob = isoDate(p.dateOfBirth), first = starts(norm(p.firstName), norm(context.first)), last = starts(norm(p.lastName), norm(context.last));
    if (dob && dob !== asked) return "mismatch";
    if (!first && !last && (p.firstName || p.lastName)) return "mismatch";
    return dob && first && last ? "match" : "review";
  });
  return same.includes("match") ? "match" : same.includes("review") ? "review" : "mismatch";
}

// Rows in the shape BHW RCM keeps, so either app can open the same search. Someone else's
// plan is counted and otherwise left out.
function readAnswer(data, context) {
  const status = String(data?.status || "").toUpperCase();
  if (status === "PENDING") return { status, results: [], error: "" };
  if (status !== "COMPLETE" || !Array.isArray(data.items) || (data.coveragesFound > 0) !== (data.items.length > 0) && data.coveragesFound !== undefined) fail(502, "unreadable");
  let others = 0;
  const results = [];
  for (const item of data.items) {
    const person = personMatch(item, context);
    if (person === "mismatch") { others += 1; continue; }
    const benefits = Array.isArray(item.benefitsInformation) ? item.benefitsInformation : [], dates = item.planDateInformation || {};
    results.push({ found: true, bhwPatientId: context.bhwPatientId, person, payer: clean(item.payer?.name), payerId: clean(item.payer?.identification, 80), memberId: clean((item.dependent?.memberId && item.dependent.memberId) || item.subscriber?.memberId, 80),
      plan: clean(benefits.find((b) => b?.planCoverage)?.planCoverage), coverageStart: dates.planBegin || dates.eligibilityBegin || null, confidence: item.confidence?.level || "", warnings: item.warnings || [], benefitsInformation: benefits, planDateInformation: dates,
      note: "Confirm patient identity and eligibility before billing." });
  }
  return { status, results, error: others ? `${others} left out: a different person.` : "" };
}

// What the page shows. Whole answers stay in the Cloud API.
function searchView(job, { onFile = [] } = {}) {
  if (!job) return { status: "none", plans: [] };
  const waited = Date.now() - Date.parse(job.startedAt || job.updatedAt || 0);
  const status = job.status === "STARTING" ? (waited > STUCK_MS ? "unsure" : "searching") : { PENDING: "searching", COMPLETE: "done", ERROR: "failed" }[job.status] || (job.discoveryId ? "searching" : "unsure");
  if (status !== "done") return { status, checkedAt: job.updatedAt, plans: [] };
  const filed = (row) => onFile.some((c) => (c.memberId && norm(c.memberId) === norm(row.memberId)) || [c.payerName, c.planName].map(norm).filter(Boolean).some((name) => name === norm(row.payer)));
  return { status, checkedAt: job.updatedAt, others: Number(/^(\d+) left out/.exec(job.error || "")?.[1] || 0),
    plans: (job.results || []).map((row, index) => ({ index, payer: row.payer || "Plan name not returned", plan: row.plan && norm(row.plan) !== norm(row.payer) ? row.plan : "", memberId: row.memberId, begins: isoDate(row.coverageStart), ends: isoDate(row.planDateInformation?.planEnd || row.planDateInformation?.eligibilityEnd),
      state: planState(row.benefitsInformation || [], isoDate(row.planDateInformation?.planEnd || row.planDateInformation?.eligibilityEnd), job.context.dos), person: row.person || "review", onFile: filed(row) })) };
}

/* ---- the two halves ------------------------------------------------------------- */

const stedi = async (url, key, options, ms) => { const response = await fetch(url, { ...options, headers: { Authorization: key, ...(options.body ? { "Content-Type": "application/json" } : {}) }, signal: AbortSignal.timeout(ms), redirect: "error" }); return { response, data: await response.json().catch(() => ({})) }; };
const goodId = (value) => /^[a-z0-9_-]{1,160}$/i.test(value || "") ? value : "";

// Starts the one paid search and waits for its answer. Runs in the background function.
async function startSearch(input, session, key) {
  const search = await searchFor(input, session), state = clean(input.state, 2).toUpperCase();
  if (!/^[A-Z]{2}$/.test(state)) fail(400, "Enter the state the patient lives in, like MD.");
  const body = JSON.stringify(searchRequest(search, state)), { context } = search;
  const begun = await store(session, { action: "begin", context, newSearch: input.again === true, requestHash: crypto.createHash("sha256").update(body).digest("hex") });
  if (!begun.acquired) return begun.job;
  const keep = (status, more = {}) => store(session, { action: "save", context, runId: begun.job.runId, status, results: [], ...more });
  let id = "";
  try {
    const { response, data } = await stedi(DISCOVERY_URL, key, { method: "POST", body }, 135000);
    id = goodId(data.discoveryId);
    // Stedi turned the request away before searching, so another try is safe.
    if ([400, 401, 402, 403, 404, 429].includes(response.status)) return (await keep("ERROR", { discoveryId: id || `refused-${response.status}`, error: "Stedi didn't accept the search." })).job;
    const answer = readAnswer(data, context);
    return (await keep(answer.status, { discoveryId: id, results: answer.results, error: answer.error })).job;
  } catch { return (await keep("UNCERTAIN", { ...(id ? { discoveryId: id } : {}), error: "The search may have reached Stedi." })).job; }
}

// Reads the saved search, and asks Stedi for the answer to a search that is still running.
// Never starts one.
async function lookAtSearch(input, session, key) {
  const { patient, context } = await searchFor(input, session);
  let { job } = await store(session, { action: "read", context });
  if (job && ["PENDING", "UNCERTAIN"].includes(job.status) && job.discoveryId && key) {
    try {
      const { response, data } = await stedi(`${DISCOVERY_URL}/${encodeURIComponent(job.discoveryId)}`, key, { method: "GET" }, 25000);
      const over = String(data.status).toUpperCase() === "ERROR", answer = over ? null : response.ok && (!data.discoveryId || data.discoveryId === job.discoveryId) ? readAnswer(data, context) : null;
      if (over || answer) job = (await store(session, { action: "save", context, runId: job.runId, discoveryId: job.discoveryId, status: over ? "ERROR" : answer.status, results: answer?.results || [], error: over ? "Stedi couldn't finish the search." : answer.error })).job;
    } catch (error) { if (error.status === 409) throw error; } // still running: the page looks again
  }
  return { patient, context, job };
}

// The plans staff said are the patient's, ready for the insurance check.
async function chosenPlans(input, session, indexes) {
  const { job } = await lookAtSearch(input, session, "");
  const rows = [...new Set(indexes)].map((index) => job?.status === "COMPLETE" ? job.results[index] : null);
  if (!rows.length || rows.some((row) => !row?.payer)) fail(409, "That search changed. Open the patient again and tick the plans.");
  const medicare = rows.find((row) => /medicare|\bcms\b/i.test(row.payer) && normalizeMedicareMbi(row.memberId).length === 11);
  return { mbi: medicare ? normalizeMedicareMbi(medicare.memberId) : "", coverages: rows.map((row) => ({ payerName: row.payer, planName: row.plan || "", memberId: row === medicare ? "" : row.memberId || "", insuranceType: row === medicare ? "original-medicare" : "", order: "" })) };
}

module.exports = { startSearch, lookAtSearch, searchView, chosenPlans, readAnswer, searchRequest, planState, personMatch };
