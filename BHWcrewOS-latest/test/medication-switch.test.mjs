import test from "node:test";
import assert from "node:assert/strict";

import { buildEncounterPacket } from "../engine/encounter-workflow.mjs";
import { buildMedicationEpaCases } from "../engine/medication-epa-workbench.mjs";
import {
  buildMedicationAuthorizationReadiness,
  medicationAction,
  medicationAuthorizationCandidates,
  medicationAuthorizationDocument,
} from "../engine/medication-prior-auth.mjs";
import { medicationIdentity } from "../engine/medication-switch.mjs";
import { detectStructuredEncounter, normalizeMedication } from "../engine/structured-encounter.mjs";

// Made-up sentences and the synthetic patient BHW0000 only.
const candidatesFor = (text) => medicationAuthorizationCandidates({ note: text, medications: [text] });

const encounterFor = (note, extra = {}) => ({
  id: "ENC-SYNTH-SWITCH",
  encounterId: "ENC-SYNTH-SWITCH",
  bhwPatientId: "BHW0000",
  completedAt: "2026-12-26T15:00:00.000Z",
  provider: "Synthetic Provider",
  payer: "Synthetic Health Plan",
  note,
  ...extra,
});

test("a new start, a switch and a dose increase are told apart", () => {
  assert.equal(medicationAction("Start semaglutide 0.25 mg weekly"), "new");
  assert.equal(candidatesFor("Start semaglutide 0.25 mg weekly").length, 1);
  assert.equal(medicationAction("Switch from sertraline to fluoxetine 20 mg daily"), "switched");
  assert.equal(candidatesFor("Switch from sertraline to fluoxetine 20 mg daily").length, 1);
  assert.equal(medicationAction("Increase sertraline from 50 mg to 100 mg daily"), "changed");
  assert.equal(candidatesFor("Increase sertraline from 50 mg to 100 mg daily").length, 0);
});

test("each way of writing a switch is suggested for the new drug and its own dose", () => {
  const cases = [
    ["Switch from sertraline to fluoxetine 20 mg daily", "fluoxetine", "20 mg daily"],
    ["Stop sertraline, switch to fluoxetine 20 mg", "fluoxetine", "20 mg"],
    ["Replace sertraline with fluoxetine", "fluoxetine", ""],
    ["Sertraline was replaced by fluoxetine 20 mg", "fluoxetine", "20 mg"],
    ["Changing to Ozempic", "Ozempic", ""],
    ["Change lisinopril to losartan 50 mg daily", "losartan", "50 mg daily"],
    ["Switch to fluoxetine 20 mg at bedtime from sertraline 50 mg", "fluoxetine", "20 mg at bedtime"],
    ["Switch sertraline due to nausea to fluoxetine 20 mg daily", "fluoxetine", "20 mg daily"],
    ["Not tolerating sertraline, switch to fluoxetine 20 mg", "fluoxetine", "20 mg"],
    ["Cross-taper from sertraline to Trintellix 5 mg daily", "Trintellix", "5 mg daily"],
    ["Transition from Lantus 20 units to Basaglar 20 units nightly", "Basaglar", "20 units nightly"],
    ["Continue sertraline 50 mg and switch lisinopril to losartan 50 mg", "losartan", "50 mg"],
    ["If insurance approves, switch to Wegovy 0.25 mg weekly", "Wegovy", "0.25 mg weekly"],
  ];
  for (const [text, name, dose] of cases) {
    assert.equal(medicationAction(text), "switched", text);
    const [candidate] = candidatesFor(text);
    assert.equal(candidate?.name, name, text);
    assert.equal(candidate.doseFrequency, dose, text);
    assert.equal(candidate.sourceText, text, "the documented sentence is kept whole");
  }
});

test("a new dose, time or form of the same drug suggests nothing", () => {
  for (const text of [
    "Sertraline changed from 50 mg to 100 mg daily",
    "Metformin dose changed to 1000 mg",
    "Change atorvastatin 20 mg to 40 mg nightly",
    "Switch metoprolol to evening dosing",
    "Change metoprolol to twice daily",
    "Switch metoprolol tartrate to metoprolol succinate 50 mg daily",
    "Metformin IR switched to metformin ER 500 mg",
  ]) {
    assert.equal(medicationAction(text), "changed", text);
    assert.equal(candidatesFor(text).length, 0, text);
  }
});

test("switches that did not happen, or are not about a drug, suggest nothing", () => {
  for (const text of [
    "Declined switching to fluoxetine; continue sertraline 50 mg",
    "Do not switch to Ozempic 0.25 mg",
    "Previously switched from sertraline to fluoxetine, 20 mg",
    "Continue fluoxetine 20 mg daily (switched to fluoxetine last month)",
    "No change to lisinopril 10 mg",
    "Switch to a different SSRI",
    "Patient switched to night shift and continues lisinopril 10 mg daily",
    "Continue lisinopril 10 mg; change pharmacy to Walgreens",
    "Transitioned to high school; continue Concerta 18 mg",
  ]) {
    assert.notEqual(medicationAction(text), "switched", text);
    assert.equal(candidatesFor(text).length, 0, text);
  }
});

test("stopping one drug and starting another in one sentence suggests the new one", () => {
  const [candidate] = candidatesFor("Stop sertraline and start fluoxetine 20 mg daily");
  assert.equal(candidate.action, "new");
  assert.equal(candidate.name, "fluoxetine");
  assert.equal(candidate.doseFrequency, "20 mg daily");
  for (const text of [
    "Stopped sertraline and started having headaches",
    "Stop ibuprofen 800 mg and start physical therapy",
    "Hold metformin 48 hours and restart metformin 500 mg after contrast",
  ]) {
    assert.equal(medicationAction(text), "stopped", text);
    assert.equal(candidatesFor(text).length, 0, text);
  }
});

test("the packet asks about the new drug, not the one it replaced", () => {
  const note = "Switch from Adderall XR 20 mg to Vyvanse 30 mg every morning.";
  const packet = buildEncounterPacket(encounterFor(note));
  assert.equal(packet.medicationEpaCases.length, 1);
  assert.equal(packet.medicationEpaCases[0].medicationName, "Vyvanse");
  assert.equal(packet.medicationEpaCases[0].action, "switched");
  assert.equal(packet.tasks.some((task) => task.type === "medication_authorization"), false, "a switch is a suggestion, not a task");

  const answers = Object.fromEntries(buildMedicationAuthorizationReadiness(packet).candidates[0].questions.map((item) => [item.id, item.answer]));
  assert.equal(answers.requested_medication, "Vyvanse 30 mg every morning");
  assert.equal(answers.request_type, "switched");
  assert.match(medicationAuthorizationDocument(packet), /Documented request: Switch from Adderall XR 20 mg to Vyvanse/);

  const [jardiance] = candidatesFor("Switch from Ozempic to Jardiance 10 mg daily");
  assert.deepEqual(jardiance.questionSets, [], "no GLP-1 prompts for a drug that is not a GLP-1");
});

test("a switch written without a dose is still found in the note", () => {
  for (const note of ["Mood is unchanged. Switch from Lexapro to Trintellix.", "Replace sertraline with fluoxetine.", "Changing to Ozempic."]) {
    assert.equal(buildEncounterPacket(encounterFor(note)).medicationEpaCases.length, 1, note);
  }
  assert.equal(detectStructuredEncounter("Patient switched to night shift. Family transitioned to a new home.").medications.length, 0);
});

test("a case that opens above a saved one does not take its answers or status", () => {
  const medications = ["Switch from sertraline to fluoxetine 20 mg daily", "Start Wegovy 0.25 mg weekly"].map(normalizeMedication);
  const savedEarlier = [{ ...medications[0], action: "changed" }, medications[1]];
  const saved = buildMedicationEpaCases(encounterFor("", { medications: savedEarlier }));
  assert.equal(saved.length, 1);
  saved[0].status = "approved";

  const [fluoxetine, wegovy] = buildMedicationEpaCases(encounterFor("", { medications }), saved);
  assert.equal(fluoxetine.medicationName, "fluoxetine");
  assert.equal(fluoxetine.status, "draft");
  assert.notEqual(fluoxetine.id, wegovy.id);
  assert.equal(wegovy.status, "approved");
});

test("a saved approval stays with its drug when the note or medication list is edited", () => {
  const packet = buildEncounterPacket(encounterFor("Switch from sertraline to fluoxetine 20 mg daily."));
  packet.medicationEpaCases[0].status = "approved";
  packet.medicationEpaCases[0].submission.reference = "SYNTH-REF";
  const afterEdit = (note) => buildEncounterPacket({ ...packet, note, medications: [], tasks: [], documents: [] }).medicationEpaCases;

  const [bupropion] = afterEdit("Switch from sertraline to bupropion 150 mg daily.");
  assert.equal(bupropion.medicationName, "bupropion");
  assert.equal(bupropion.status, "draft");
  assert.equal(bupropion.submission.reference, "");
  assert.notEqual(bupropion.id, packet.medicationEpaCases[0].id);

  const moved = afterEdit("Start semaglutide 0.25 mg weekly. Switch from sertraline to fluoxetine 20 mg daily.");
  assert.deepEqual(moved.map((item) => item.status), ["draft", "approved"]);
  assert.equal(moved[1].submission.reference, "SYNTH-REF");
  assert.equal(new Set(moved.map((item) => item.id)).size, 2);

  const [newDose] = afterEdit("Switch from sertraline to fluoxetine 40 mg daily.");
  assert.equal(newDose.status, "approved");
});

test("a drug is recognized across dose, wording and brand-only names", () => {
  assert.equal(medicationIdentity("Start semaglutide 0.25 mg weekly"), medicationIdentity("semaglutide 0.5 mg"));
  assert.equal(medicationIdentity("Start Zorblax 5 mg daily"), medicationIdentity("Zorblax 10 mg"));
  assert.notEqual(medicationIdentity("insulin lispro"), medicationIdentity("Start insulin glargine 10 units"));
});
