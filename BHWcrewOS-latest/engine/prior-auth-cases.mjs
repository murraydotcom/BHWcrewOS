// The prior authorization (PA) section: one list, across patients, of the cases people
// started, plus starting one by hand for a visit that is open or closed.
// Each case is saved beside its visit. Nothing here changes a note, a code, a visit's
// status or a provider's sign-off.
import {
  buildMedicationEpaCases,
  isMedicationEpaCaseComplete,
  medicationApprovalExpiry,
  medicationApprovalReminders,
  medicationEpaCaseUrgency,
  normalizePriorAuthCase,
  providerQuestionSummary,
} from "./medication-epa-workbench.mjs";
import { medicationAuthorizationCandidates } from "./medication-prior-auth.mjs";
import { medicationIdentity } from "./medication-switch.mjs";
import { isPriorAuthDismissed, isPriorAuthStarted, priorAuthMark, startPriorAuth, startedPriorAuths } from "./prior-auth-state.mjs";
import { normalizeMedication } from "./structured-encounter.mjs";

const clean = (value, max = 500) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);

export const PRIOR_AUTH_KINDS = Object.freeze({
  medication: "Medicine",
  imaging: "Imaging or test",
  procedure: "Procedure or surgery",
  equipment: "Equipment or supplies",
  therapy: "Therapy or other service",
});
export const SERVICE_NOTE_ID = "pa:service-in-note";

// Services keep their kind in the case's action, which BHW Cloud already saves.
export const priorAuthKind = (item = {}) => (item.action !== "medication" && PRIOR_AUTH_KINDS[item.action] ? item.action : "medication");
const identity = (kind, name) => (kind === "medication"
  ? `medication:${medicationIdentity(name)}`
  : `service:${clean(name, 240).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()}`);
const patientOf = (value) => clean(value, 80).toUpperCase();

// The note's wording can arrive as "Start Wegovy 0.25 mg weekly."; people read the drug.
export const priorAuthName = (item = {}) => clean(item.medicationName, 240)
  .replace(/^(?:start|begin|initiate|restart|resume|add|prescribe|trial of)\s+(?=\S)/i, "").replace(/[.;,\s]+$/, "");

export function priorAuthStage(item = {}) {
  if (item.status === "approved") return "approved";
  if (isMedicationEpaCaseComplete(item)) return "finished";
  if (["submitted_external", "pending", "appeal"].includes(item.status)) return "payer";
  if (["draft", "provider_review"].includes(item.status || "draft")) return "provider";
  return "staff";
}
export const PRIOR_AUTH_STAGES = Object.freeze({
  provider: "Needs provider answers",
  staff: "With staff",
  payer: "Waiting on the payer",
  approved: "Approved",
  finished: "Finished",
});

export function priorAuthEntries(encounters = [], now = new Date()) {
  const visits = [].concat(encounters || []);
  const reminders = medicationApprovalReminders(visits, now);
  const urgencyRank = { overdue: 0, critical: 1, warning: 2, ontrack: 3, complete: 4 };
  return visits.flatMap((visit) => startedPriorAuths(visit.medicationEpaCases).map((caseItem) => {
    const renewal = (reminders.get(visit.id) || []).find((item) => item.caseId === caseItem.id) || null;
    const urgency = medicationEpaCaseUrgency(caseItem, now);
    const stage = priorAuthStage(caseItem);
    return {
      key: `${visit.id}|${caseItem.id}`,
      encounterId: visit.id,
      bhwPatientId: patientOf(visit.bhwPatientId),
      visitClosed: visit.status === "closed",
      kind: priorAuthKind(caseItem),
      caseItem,
      stage,
      urgency,
      renewal,
      questions: providerQuestionSummary(caseItem).missing,
      started: priorAuthMark(caseItem)?.state === "started" ? priorAuthMark(caseItem) : null,
      level: renewal?.level || urgency.level,
    };
  })).sort((left, right) => urgencyRank[left.level] - urgencyRank[right.level]
    || String(left.urgency.dueAt).localeCompare(String(right.urgency.dueAt)));
}

export function priorAuthTotals(entries = []) {
  const count = (test) => entries.filter(test).length;
  return {
    open: count((entry) => !["approved", "finished"].includes(entry.stage)),
    overdue: count((entry) => entry.urgency.overdue),
    provider: count((entry) => entry.stage === "provider"),
    staff: count((entry) => entry.stage === "staff"),
    payer: count((entry) => entry.stage === "payer"),
    renewals: count((entry) => entry.renewal),
  };
}

// A case already open, or already approved and not yet due for renewal, for the same
// patient and the same drug or service on any visit.
export function findActivePriorAuth(encounters = [], { bhwPatientId, kind = "medication", name } = {}, now = new Date()) {
  const patient = patientOf(bhwPatientId);
  const wanted = identity(kind, name);
  if (!patient || !clean(name)) return null;
  return priorAuthEntries(encounters, now).find((entry) => {
    if (entry.bhwPatientId !== patient || identity(entry.kind, entry.caseItem.medicationName) !== wanted) return false;
    if (entry.stage === "approved") return !["expired", "expiring"].includes(medicationApprovalExpiry(entry.caseItem, now).state);
    return entry.stage !== "finished";
  }) || null;
}

const SERVICE_QUESTIONS = [
  ["requested_service", "What service is requested, and its code if known?"],
  ["diagnosis_indication", "What diagnosis and clinical indication support the request?"],
  ["clinical_findings", "What symptoms, exam findings or results support the request?"],
  ["prior_treatment", "What has already been tried, for how long, and what happened?"],
  ["urgency", "How soon is it needed, and is it urgent?"],
  ["service_location", "Where will it be done, or who will supply it?"],
];

// Starts a case by hand on a visit that is open or closed. A medicine that the note
// already suggests is started from that suggestion, so there is one case for it.
export function startPriorAuthForVisit(visit = {}, { kind = "medication", name = "", reason = "" } = {}, person = "", now = new Date()) {
  const wanted = clean(name, 240);
  const type = PRIOR_AUTH_KINDS[kind] ? kind : "medication";
  if (!wanted) return { ok: false, reason: "Enter the medicine or service." };
  const cases = [].concat(visit.medicationEpaCases || []);
  const same = (item) => priorAuthKind(item) === type && identity(type, item.medicationName) === identity(type, wanted);
  const suggestion = cases.find((item) => same(item) && !isPriorAuthStarted(item));
  if (suggestion) {
    const started = startPriorAuth(suggestion, person, now);
    return { ok: true, caseItem: started, cases: cases.map((item) => (item === suggestion ? started : item)) };
  }
  const at = new Date(now).toISOString();
  const why = clean(reason, 700);
  let draft;
  if (type === "medication") {
    const request = { ...normalizeMedication(`Start ${wanted}`, 0), name: wanted.replace(/\s+\d.*$/, "") || wanted };
    [draft] = buildMedicationEpaCases({ ...visit, medications: [request], medicationEpaCases: [] }, [], now)
      .filter((item) => identity(type, item.medicationName) === identity(type, wanted));
  }
  draft ||= {
    questions: (type === "medication" ? [["requested_medication", "Requested medication, strength, route, and frequency"], ...SERVICE_QUESTIONS.slice(1, 5)] : SERVICE_QUESTIONS)
      .map(([id, label], index) => {
        const answer = index === 0 ? wanted : id === "diagnosis_indication" ? clean([].concat(visit.diagnoses || []).join(", ")) : "";
        return { id, label, answer, audience: "provider", disposition: answer ? "answered" : "unanswered", source: "encounter_readiness" };
      }),
  };
  const slug = identity(type, wanted).replace(/[^a-z0-9]+/g, "-").slice(0, 150);
  const taken = new Set(cases.map((item) => item.id));
  let id = `pa:${slug}`;
  for (let copy = 2; taken.has(id); copy += 1) id = `pa:${slug}:${copy}`;
  const caseItem = startPriorAuth(normalizePriorAuthCase({
    ...draft,
    id,
    medicationId: "",
    medicationKey: id,
    medicationName: type === "medication" ? draft.medicationName || wanted : wanted,
    sourceText: why ? `${wanted}. Why it was started: ${why}` : `${wanted}. Started by hand, not from the note.`,
    action: type === "medication" ? "requested" : type,
    createdAt: at,
    nextActionAt: "",
  }, visit, now), person, now);
  return { ok: true, caseItem, cases: [...cases, caseItem] };
}

// Coverage wording in a note that names no medicine, such as an MRI that needs approval.
const COVERAGE_WORDING = /prior auth|authorization|not covered|step therapy/i;
export function serviceSuggestion(visit = {}) {
  const note = String(visit.note || "");
  if (!COVERAGE_WORDING.test(note) || medicationAuthorizationCandidates(visit).length) return null;
  const sentence = note.split(/\n+|(?<=[.!?])\s+/).map((part) => clean(part, 300)).find((part) => COVERAGE_WORDING.test(part)) || "";
  const cases = [].concat(visit.medicationEpaCases || []);
  if (cases.some((item) => priorAuthKind(item) !== "medication" && item.id !== SERVICE_NOTE_ID && isPriorAuthStarted(item))) return null;
  if (cases.some((item) => item.id === SERVICE_NOTE_ID && isPriorAuthDismissed(item) && item.sourceText === sentence)) return null;
  return { sentence };
}

export function serviceSuggestionCase(visit = {}, sentence = "", now = new Date()) {
  return normalizePriorAuthCase({
    id: SERVICE_NOTE_ID, medicationKey: SERVICE_NOTE_ID, medicationName: "Service named in the note", sourceText: sentence, action: "therapy", questions: [],
  }, visit, now);
}

// What staff still have to look up before they can tell whether a PA is needed.
export function insuranceGap(caseItem = {}) {
  const profile = caseItem.coverageProfile || {};
  if (!clean(profile.payer) || /^unknown payer$/i.test(clean(profile.payer))) return "Insurance is missing on this visit.";
  if (!profile.payerProfileId || profile.payerProfileId === "unknown") return "This plan isn't matched yet. Check the payer and plan type on the card.";
  if (!clean(profile.memberId)) return "The member ID is missing.";
  return "";
}

export function addProviderQuestion(item = {}, text = "", person = "", now = new Date()) {
  const label = clean(text, 1000);
  if (!label) return item;
  const at = new Date(now).toISOString();
  return {
    ...item,
    updatedAt: at,
    questions: [...[].concat(item.questions || []), { id: `staff:${new Date(now).getTime()}`, label, answer: "", audience: "provider", disposition: "unanswered", source: "staff_question" }],
    events: [...[].concat(item.events || []), { at, text: `Question for the provider added by ${clean(person, 160) || "BHW staff"}` }].slice(-50),
  };
}
