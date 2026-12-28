import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { buildEncounterPacket, refreshEncounterIntelligence } from "../engine/encounter-workflow.mjs";
import { medicationEpaSummary } from "../engine/medication-epa-workbench.mjs";
import {
  addProviderQuestion, findActivePriorAuth, insuranceGap, priorAuthEntries, priorAuthTotals, serviceSuggestion, serviceSuggestionCase, startPriorAuthForVisit,
} from "../engine/prior-auth-cases.mjs";
import {
  canTakeBackPriorAuth, dismissPriorAuth, isPriorAuthDismissed, isPriorAuthStarted, priorAuthMark, restorePriorAuth, startPriorAuth, startedPriorAuths, suggestedPriorAuths, takeBackPriorAuth,
} from "../engine/prior-auth-state.mjs";
import { visitSafetyStrip } from "../engine/visit-safety-strip.mjs";

// Made-up sentences and the synthetic patient BHW0000 only.
const NOW = new Date("2026-12-27T15:00:00.000Z");
const STAFF = "Synthetic Staff, Medical Assistant";
const visit = (extra = {}) => buildEncounterPacket({
  id: "ENC-SYNTH-START", bhwPatientId: "BHW0000", completedAt: "2026-12-20T15:00:00.000Z",
  provider: "Synthetic Provider", payer: "CareFirst Medicare Advantage", diagnoses: ["F33.1"],
  note: "Made-up test visit.\nSwitch from sertraline to fluoxetine 20 mg daily.", ...extra,
});
const PA_TYPES = ["medication_authorization", "authorization"];
const paWork = (row) => [...row.tasks, ...row.documents].filter((item) => PA_TYPES.includes(item.type));

test("a drug switch is a suggestion: nothing is counted, overdue or tasked", () => {
  const row = visit();
  assert.equal(suggestedPriorAuths(row.medicationEpaCases).length, 1);
  assert.deepEqual(priorAuthEntries([row], NOW), []);
  assert.deepEqual(paWork(row), []);
  const strip = visitSafetyStrip(row).items;
  assert.equal(strip.find((item) => item.id === "pa").label, "No open PA");
  assert.equal(strip.find((item) => item.id === "pa-suggested").label, "1 possible PA to look at");
  assert.equal(strip.find((item) => item.id === "pa-suggested").level, "quiet");
});

test("starting records who and when, and the first follow-up runs from then", () => {
  const row = visit();
  row.medicationEpaCases = [startPriorAuth(row.medicationEpaCases[0], STAFF, NOW)];
  refreshEncounterIntelligence(row, NOW);
  const [entry] = priorAuthEntries([row], NOW);
  assert.deepEqual(entry.started, { state: "started", by: STAFF, at: NOW.toISOString() });
  assert.equal(entry.urgency.overdue, false);
  assert.equal(entry.urgency.dueAt, "2026-12-28T15:00:00.000Z");
  assert.equal(entry.stage, "provider");
  assert.equal(priorAuthTotals([entry]).open, 1);
  assert.equal(paWork(row).length, 2);
  assert.equal(startPriorAuth(row.medicationEpaCases[0], "Someone Else", NOW), row.medicationEpaCases[0]);
});

test("not needed stays quiet for that drug and a different drug is suggested again", () => {
  const row = visit();
  row.medicationEpaCases = [dismissPriorAuth(row.medicationEpaCases[0], STAFF, NOW)];
  refreshEncounterIntelligence(row, NOW);
  assert.equal(suggestedPriorAuths(row.medicationEpaCases).length, 0);
  assert.equal(isPriorAuthDismissed(row.medicationEpaCases[0]), true);
  assert.equal(isPriorAuthStarted(row.medicationEpaCases[0]), false);
  const dose = buildEncounterPacket({ ...row, medications: [], note: row.note.replace("20 mg", "40 mg") });
  assert.equal(suggestedPriorAuths(dose.medicationEpaCases).length, 0, "a new dose of the same drug stays quiet");
  const changed = buildEncounterPacket({ ...row, medications: [], note: row.note.replace("fluoxetine", "bupropion") });
  assert.deepEqual(suggestedPriorAuths(changed.medicationEpaCases).map((item) => item.medicationName), ["bupropion"]);
  const again = restorePriorAuth(row.medicationEpaCases[0], STAFF, NOW);
  assert.equal(suggestedPriorAuths([again]).length, 1);
  assert.equal(priorAuthMark(again).state, "suggested");
});

test("older cases: untouched ones become suggestions, anything staff entered stays started", () => {
  const [untouched] = visit().medicationEpaCases;
  assert.equal(isPriorAuthStarted(untouched), false);
  const touched = [
    { status: "provider_review" },
    { submission: { ...untouched.submission, reference: "TEST-REF-0000" } },
    { submission: { ...untouched.submission, followUpAt: "2027-01-05T14:00:00.000Z" } },
    { submission: { ...untouched.submission, method: "fax" } },
    { coverageEvidence: { ...untouched.coverageEvidence, notes: "Made-up call note" } },
    { providerReview: { attested: true, attestedBy: "Synthetic Provider" } },
    { payerQuestionnaire: { rawText: "Made-up question?" } },
    { questions: [{ ...untouched.questions[0], source: "provider" }] },
    { questions: [{ ...untouched.questions[0], disposition: "not_applicable" }] },
    { nextActionAt: "2027-01-02T14:00:00.000Z" },
    { events: [{ at: NOW.toISOString(), text: "Status changed from Draft to Provider review" }] },
  ];
  touched.forEach((change) => assert.equal(isPriorAuthStarted({ ...untouched, ...change }), true, JSON.stringify(change)));
});

test("a started case stays in the list after its drug leaves the note", () => {
  const row = visit();
  row.medicationEpaCases = [startPriorAuth(row.medicationEpaCases[0], STAFF, NOW)];
  const edited = buildEncounterPacket({ ...row, medications: [], note: "Made-up test visit. Continue sertraline 50 mg daily." });
  assert.deepEqual(priorAuthEntries([edited], NOW).map((entry) => entry.caseItem.medicationName), ["fluoxetine"]);
});

test("one can be started by hand on a closed, signed visit without changing what was signed", () => {
  // Built twice, as the page does when it loads a saved visit.
  const signed = buildEncounterPacket(visit({
    status: "closed", providerApproved: true, codes: ["99213"], note: "Made-up test visit. Continue sertraline 50 mg daily.",
    crewDocumentation: { generation: null, review: { actorId: "crew:synthetic", actorName: "Synthetic Provider", at: "2026-12-20T17:00:00.000Z" } },
  }));
  const before = JSON.parse(JSON.stringify(signed));
  const result = startPriorAuthForVisit(signed, { kind: "medication", name: "Wegovy 0.25 mg weekly", reason: "The pharmacy called" }, STAFF, NOW);
  assert.equal(result.ok, true);
  const saved = JSON.parse(JSON.stringify(buildEncounterPacket({ ...signed, medicationEpaCases: result.cases })));
  const changed = Object.keys(before).filter((key) => JSON.stringify(before[key]) !== JSON.stringify(saved[key]));
  assert.deepEqual(changed, ["medicationEpaCases"]);
  const [entry] = priorAuthEntries([saved], NOW);
  assert.equal(entry.visitClosed, true);
  assert.equal(entry.caseItem.medicationName, "Wegovy");
  assert.match(entry.caseItem.sourceText, /The pharmacy called/);
  assert.ok(entry.caseItem.questions.some((item) => item.id === "glp1_metrics"), "drug-specific questions come with it");
  assert.ok(entry.questions > 0, "what the note doesn't say is left for the provider");
});

test("a signed visit keeps the prior authorization draft it was signed with", () => {
  const open = visit();
  const document = { id: "document:medication_authorization", type: "medication_authorization", title: "Old draft", status: "draft", content: "Old text", generatedContent: "Old text", updatedAt: "2026-12-20T16:00:00.000Z" };
  const signed = buildEncounterPacket({ ...open, providerApproved: true, documents: [...open.documents, document] });
  assert.deepEqual(signed.documents.find((item) => item.id === document.id), document);
  assert.equal(signed.tasks.some((item) => item.type === "medication_authorization"), false);
  assert.equal(buildEncounterPacket({ ...open, documents: [document] }).documents.some((item) => item.id === document.id), false, "an open visit drops the untouched draft");
});

test("services such as imaging can be started, with their own questions", () => {
  const row = visit({ note: "Made-up test visit. MRI of the lumbar spine is not covered without prior authorization." });
  assert.match(serviceSuggestion(row).sentence, /MRI/);
  assert.deepEqual(paWork(row), []);
  const result = startPriorAuthForVisit(row, { kind: "imaging", name: "MRI lumbar spine" }, STAFF, NOW);
  const next = buildEncounterPacket({ ...row, medicationEpaCases: result.cases });
  const [entry] = priorAuthEntries([next], NOW);
  assert.equal(entry.kind, "imaging");
  assert.deepEqual(entry.caseItem.questions.map((item) => item.id).slice(0, 2), ["requested_service", "diagnosis_indication"]);
  assert.equal(entry.caseItem.questions[1].answer, "F33.1");
  assert.equal(serviceSuggestion(next), null);
  const quiet = { ...row, medicationEpaCases: [dismissPriorAuth(serviceSuggestionCase(row, serviceSuggestion(row).sentence, NOW), STAFF, NOW)] };
  assert.equal(serviceSuggestion(quiet), null);
  assert.equal(serviceSuggestion(visit()), null, "a named medicine is suggested by itself");
});

test("a second case for the same patient and drug is caught, on any visit", () => {
  const first = visit();
  first.medicationEpaCases = [startPriorAuth(first.medicationEpaCases[0], STAFF, NOW)];
  const later = visit({ id: "ENC-SYNTH-LATER" });
  const ask = { bhwPatientId: "bhw0000", name: "Fluoxetine 40 mg" };
  assert.equal(findActivePriorAuth([later, first], ask, NOW).encounterId, "ENC-SYNTH-START");
  assert.equal(findActivePriorAuth([later], ask, NOW), null, "a suggestion is not a case");
  assert.equal(findActivePriorAuth([first], { ...ask, bhwPatientId: "SYNTH-OTHER" }, NOW), null);
  assert.equal(findActivePriorAuth([first], { ...ask, name: "bupropion" }, NOW), null);
  const as = (status, expirationAt = "") => { first.medicationEpaCases[0] = { ...first.medicationEpaCases[0], status, submission: { ...first.medicationEpaCases[0].submission, expirationAt } }; return findActivePriorAuth([first], ask, NOW); };
  assert.equal(as("closed"), null);
  assert.ok(as("approved", "2027-10-01T12:00:00.000Z"));
  assert.equal(as("approved", "2027-01-05T12:00:00.000Z"), null, "one due for renewal can be started again");
});

test("starting a drug the note suggests uses that suggestion", () => {
  const row = visit();
  const result = startPriorAuthForVisit(row, { kind: "medication", name: "fluoxetine 20 mg" }, STAFF, NOW);
  assert.equal(result.cases.length, 1);
  assert.equal(result.caseItem.id, row.medicationEpaCases[0].id);
  assert.equal(startPriorAuthForVisit(row, { name: " " }, STAFF, NOW).ok, false);
});

test("a case started by mistake comes off the list and keeps what was entered", () => {
  const row = visit();
  const started = addProviderQuestion(startPriorAuth(row.medicationEpaCases[0], STAFF, NOW), "Was bupropion tried?", STAFF, NOW);
  row.medicationEpaCases = [takeBackPriorAuth(started, STAFF, NOW)];
  refreshEncounterIntelligence(row, NOW);
  assert.equal(startedPriorAuths(row.medicationEpaCases).length, 0);
  assert.equal(suggestedPriorAuths(row.medicationEpaCases).length, 0);
  assert.equal(priorAuthEntries([row], NOW).length, 0);
  assert.equal(paWork(row).length, 0);
  assert.equal(findActivePriorAuth([row], { bhwPatientId: row.bhwPatientId, name: "fluoxetine" }, NOW), null);
  const [back] = [restorePriorAuth(row.medicationEpaCases[0], STAFF, NOW)];
  assert.equal(isPriorAuthStarted(back), true, "work entered before comes back with it");
  assert.equal(back.questions.at(-1).label, "Was bupropion tried?");
  const again = startPriorAuthForVisit(row, { kind: "medication", name: "fluoxetine" }, STAFF, NOW);
  assert.equal(again.cases.length, 1);
  assert.equal(isPriorAuthStarted(again.caseItem), true);
});

test("a signed or submitted case can't be taken back", () => {
  const started = startPriorAuth(visit().medicationEpaCases[0], STAFF, NOW);
  assert.equal(canTakeBackPriorAuth(started), true);
  for (const change of [
    { status: "ready_for_staff" }, { status: "pending" }, { status: "approved" }, { status: "closed" },
    { providerReview: { ...started.providerReview, attested: true } },
    { submission: { ...started.submission, submittedAt: NOW.toISOString() } },
    { submission: { ...started.submission, method: "fax" } },
    { submission: { ...started.submission, expirationAt: "2027-10-01T12:00:00.000Z" } },
  ]) {
    const item = { ...started, ...change };
    assert.equal(canTakeBackPriorAuth(item), false, JSON.stringify(change));
    assert.equal(takeBackPriorAuth(item, STAFF, NOW), item);
  }
});

test("a question for the provider stays on the case and counts as unanswered", () => {
  const row = visit();
  row.medicationEpaCases = [startPriorAuth(row.medicationEpaCases[0], STAFF, NOW)];
  const before = priorAuthEntries([row], NOW)[0].questions;
  row.medicationEpaCases = [addProviderQuestion(row.medicationEpaCases[0], "Was bupropion tried?", STAFF, NOW)];
  refreshEncounterIntelligence(row, NOW);
  assert.equal(priorAuthEntries([row], NOW)[0].questions, before + 1);
  assert.equal(startedPriorAuths(row.medicationEpaCases)[0].questions.at(-1).label, "Was bupropion tried?");
});

test("the suggestion says what is missing about the insurance", () => {
  const gap = (extra) => insuranceGap(visit(extra).medicationEpaCases[0]);
  assert.match(gap({ payer: "" }), /missing on this visit/);
  assert.match(gap({ payer: "Synthetic Health Plan" }), /isn't matched/);
  assert.match(gap({}), /member ID/);
  assert.equal(gap({ coverage: { payer: "CareFirst Medicare Advantage", memberId: "SYNTH-1" } }), "");
});

test("the page counts started cases only and shows no banner until there is one", () => {
  const page = readFileSync(new URL("../provider/workflow-app.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(page, /medicationEpaSummary\(row\.medicationEpaCases/);
  assert.match(page, /totals\.open \|\| totals\.renewals\s+\? `<div class="pa-banner/);
  const html = readFileSync(new URL("../provider/workflow.html", import.meta.url), "utf8");
  for (const id of ["paView", "queueView", "paQueueBanner", "paTiles", "paList", "paDetail", "paStartBox", "paPatient", "paVisit", "paKind", "paName", "paReason", "paCreate", "paStartNote", "viewQueue", "viewPriorAuth"]) {
    assert.equal(html.split(`id="${id}"`).length, 2, `${id} appears once`);
  }
  assert.equal(medicationEpaSummary([]).open, 0);
});
