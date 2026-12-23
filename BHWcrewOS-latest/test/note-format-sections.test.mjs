import assert from "node:assert/strict";
import test from "node:test";
import { composeEncounterNote, PATIENT_AGREEMENT_LINE, PATIENT_AGREEMENT_UNDOCUMENTED } from "../engine/note-composer.mjs";

const fields = {
  bhwPatientId: "BHW0000",
  chiefConcern: "Synthetic annual visit",
  hpi: "Synthetic patient here for a yearly check.",
  problemList: "- Prehypertension (BP 128/82) — active\n- Vitamin D insufficiency (28 ng/mL) — active",
  assessment: "- R03.0 - Elevated blood-pressure reading: BP 128/82.\n- E55.9 - Vitamin D deficiency: 25(OH)D 28 ng/mL.",
  plan: "Prehypertension (R03.0):\n  - Management and treatment discussed: home BP log\nVitamin D (E55.9):\n  - Lifestyle: sun exposure",
  referrals: "Ordered referrals: none\nCurrently managed: none\nPotential referrals: cardiology if BP rises",
  followUp: "Return in 1 month for BP recheck.",
  codingSummary: "Suggested for provider review:\n- 99213 - Office visit. ICD-10-CM pairings: R03.0; E55.9",
};

test("BHW0000: note keeps list lines and orders problem list, assessment, plan, agreement, then coding", () => {
  const { note, missing } = composeEncounterNote({ ...fields, transcript: "Patient agrees with the treatment plan.", transcriptReviewed: true });
  assert.deepEqual(missing, []);
  assert.match(note, /Problem List \/ Status\n- Prehypertension \(BP 128\/82\) — active\n- Vitamin D insufficiency/);
  assert.match(note, /Assessment\n- R03\.0[^\n]*\n- E55\.9/);
  assert.match(note, /Plan\nPrehypertension \(R03\.0\):\n {2}- Management and treatment discussed/);
  const order = ["Problem List / Status", "Assessment\n", "Plan\n", "Follow-Up", PATIENT_AGREEMENT_LINE, "CPT Codes, Rationale, and ICD-10 Pairings"]
    .map((marker) => note.indexOf(marker));
  assert.ok(order.every((index) => index >= 0), "every section is present");
  assert.deepEqual([...order].sort((a, b) => a - b), order, "sections appear in the BHW order");
});

test("BHW0000: missing problem list is flagged and no agreement line appears without a plan", () => {
  const { note, missing } = composeEncounterNote({ ...fields, problemList: "", plan: "" });
  assert.ok(missing.includes("Problem List / Status"));
  assert.ok(!note.includes(PATIENT_AGREEMENT_LINE));
});

test("BHW0000: the agreement line appears only when the source or the provider documents it", () => {
  const silent = composeEncounterNote({ ...fields, transcript: "Discussed a home BP log.", transcriptReviewed: true }).note;
  assert.ok(silent.includes(PATIENT_AGREEMENT_UNDOCUMENTED));
  assert.ok(!silent.includes(PATIENT_AGREEMENT_LINE));
  const added = composeEncounterNote({ ...fields, plan: `${fields.plan}\nPatient agrees with the plan.`, transcript: "Discussed a home BP log." }).note;
  assert.ok(!added.includes(PATIENT_AGREEMENT_UNDOCUMENTED));
  assert.equal(added.match(/agrees with/g).length, 1, "the provider's own line is not repeated");
});

test("BHW0000: vitals, screenings and daily function print when their template is not selected", () => {
  const facts = {
    awv: { measurements: "BP 124/78, weight 162.4 lb", functionSafety: "Independent in ADLs and IADLs" },
    preventiveCare: { screenings: "PHQ-2 score 1; GAD-2 score 0" },
  };
  const { note, missing } = composeEncounterNote({ ...fields, ...facts, notePlan: { primaryTemplate: "established_office", modules: [] } });
  assert.match(note, /Vital Signs and Measurements\nBP 124\/78, weight 162\.4 lb/);
  assert.match(note, /Functional Ability and Safety\nIndependent in ADLs and IADLs/);
  assert.match(note, /Screening Results\nPHQ-2 score 1; GAD-2 score 0/);
  assert.deepEqual(missing, []);
  const wellness = composeEncounterNote({ ...fields, ...facts, notePlan: { primaryTemplate: "annual_wellness" } }).note;
  assert.equal(wellness.match(/162\.4 lb/g).length, 1, "nothing prints twice");
  assert.equal(wellness.match(/PHQ-2/g).length, 1);
  const plain = composeEncounterNote(fields).note;
  assert.doesNotMatch(plain, /Vital Signs|Screening Results|Functional Ability|Cognitive Assessment/);
});
