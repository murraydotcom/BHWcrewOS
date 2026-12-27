import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { buildEncounterPacket, refreshEncounterIntelligence } from "../engine/encounter-workflow.mjs";
import { buildMedicationAuthorizationReadiness } from "../engine/medication-prior-auth.mjs";
import { detectStructuredEncounter, normalizeStructuredEncounter, structuredEncounterAfterNoteEdit } from "../engine/structured-encounter.mjs";

// Made-up sentences and the synthetic patient BHW0000 only.
const NOTE = (drug) => [
  "Made-up test visit for BHW0000.",
  "Sertraline was tried for 10 weeks with inadequate response.",
  `Switch from sertraline to ${drug} daily.`,
  "Increase lisinopril from 10 mg to 20 mg daily.",
  "Follow up in 4 weeks.",
].join("\n");
const visit = (note, extra = {}) => buildEncounterPacket({
  id: "ENC-SYNTH-EDIT", bhwPatientId: "BHW0000", completedAt: "2026-12-27T07:09:00.000Z",
  provider: "Synthetic Provider", payer: "Synthetic Health Plan", note, ...extra,
});
const edit = (row, nextNote) => {
  const previous = row.note;
  row.note = nextNote;
  Object.assign(row, normalizeStructuredEncounter(structuredEncounterAfterNoteEdit(row, previous, nextNote), nextNote));
  return refreshEncounterIntelligence(row);
};
const texts = (row) => row.medications.map((item) => item.sourceText);

test("changing the drug in the note changes the medication list, the case and the after-visit summary", () => {
  const row = visit(NOTE("fluoxetine 20 mg"));
  const saved = row.medicationEpaCases[0];
  saved.submission = { ...saved.submission, reference: "TEST-REF-0000" };
  edit(row, NOTE("bupropion XL 150 mg"));
  assert.ok(texts(row).some((text) => /bupropion/.test(text)));
  assert.ok(!texts(row).some((text) => /fluoxetine/.test(text)));
  // The new drug is a fresh suggestion. The case staff worked on stays until they finish it.
  assert.equal(row.medicationEpaCases.length, 2);
  assert.match(row.medicationEpaCases[0].medicationName, /bupropion/);
  assert.match(row.medicationEpaCases[1].medicationName, /fluoxetine/);
  assert.equal(row.medicationEpaCases[1].submission.reference, "TEST-REF-0000");
  assert.equal(row.medicationEpaCases[0].submission.reference, "");
  const avs = row.documents.find((item) => item.type === "instructions").content;
  assert.match(avs, /bupropion/);
  assert.doesNotMatch(avs, /fluoxetine/);
});

test("lines typed into the lists stay and removed lines stay removed", () => {
  const before = NOTE("fluoxetine 20 mg");
  const current = {
    ...detectStructuredEncounter(before),
    medications: ["Switch from sertraline to fluoxetine 20 mg daily.", "Vitamin D 1000 units daily"],
    orders: ["CBC in 4 weeks"],
  };
  const next = structuredEncounterAfterNoteEdit(current, before, NOTE("bupropion XL 150 mg"));
  assert.deepEqual(next.medications.map((item) => item.sourceText), ["Vitamin D 1000 units daily", "Switch from sertraline to bupropion XL 150 mg daily."]);
  assert.deepEqual(next.medications.map((item) => item.id), ["medication:1", "medication:2"]);
  assert.deepEqual(next.orders, ["CBC in 4 weeks"]);
});

test("an edit elsewhere in the note leaves the lists and the saved case alone", () => {
  const row = visit(NOTE("fluoxetine 20 mg"));
  row.medicationEpaCases[0].submission = { ...row.medicationEpaCases[0].submission, reference: "TEST-REF-0000" };
  const before = texts(row);
  edit(row, `${row.note}\nPatient is sleeping better.`);
  assert.deepEqual(texts(row), before);
  assert.equal(row.medicationEpaCases[0].submission.reference, "TEST-REF-0000");
});

test("the page remembers the note from before the edit", () => {
  const page = readFileSync(new URL("../provider/workflow-app.mjs", import.meta.url), "utf8");
  const typing = page.slice(page.indexOf('$("dNote").oninput'), page.indexOf('$("dNote").onblur'));
  assert.ok(typing.indexOf("noteBeforeEdit.set(row.id, row.note)") > 0);
  assert.ok(typing.indexOf("noteBeforeEdit.set(row.id, row.note)") < typing.indexOf("row.note = nextNote"));
});

test("the length of an earlier trial does not answer the quantity question", () => {
  const answerFor = (note) => buildMedicationAuthorizationReadiness(visit(note)).candidates[0]
    .questions.find((item) => item.id === "quantity_duration");
  assert.equal(answerFor(NOTE("fluoxetine 20 mg")).status, "needs_provider");
  assert.equal(answerFor(`${NOTE("fluoxetine 20 mg")}\nFluoxetine 20 mg, 30 tablets, 30-day supply.`).status, "documented");
  assert.equal(answerFor("Switch from sertraline to fluoxetine 20 mg daily for 12 weeks.").status, "documented");
});
