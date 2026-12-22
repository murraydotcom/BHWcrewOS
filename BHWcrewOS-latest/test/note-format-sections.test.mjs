import assert from "node:assert/strict";
import test from "node:test";
import { composeEncounterNote, PATIENT_AGREEMENT_LINE, PRIMARY_NOTE_TEMPLATES } from "../engine/note-composer.mjs";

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
  const { note, missing } = composeEncounterNote({ ...fields, transcriptReviewed: true });
  assert.deepEqual(missing, []);
  assert.match(note, /Problem List \/ Status\n- Prehypertension \(BP 128\/82\) — active\n- Vitamin D insufficiency/);
  assert.match(note, /Assessment\n- R03\.0[^\n]*\n- E55\.9/);
  assert.match(note, /Plan\nPrehypertension \(R03\.0\):\n {2}- Management and treatment discussed/);
  const order = ["Problem List / Status", "Assessment\n", "Plan\n", "Follow-Up", PATIENT_AGREEMENT_LINE, "CPT Codes, Rationale, and ICD-10 Pairings"]
    .map((marker) => note.indexOf(marker));
  assert.ok(order.every((index) => index >= 0), "every section is present");
  assert.deepEqual([...order].sort((a, b) => a - b), order, "sections appear in the BHW order");
});

test("BHW0000: missing problem list is flagged and the agreement line remains without a plan", () => {
  const { note, missing } = composeEncounterNote({ ...fields, problemList: "", plan: "" });
  assert.ok(missing.includes("Problem List / Status"));
  assert.ok(note.includes(PATIENT_AGREEMENT_LINE));
});

test("BHW0000: every visit template emits the requested sentence exactly once, without asserting agreement", () => {
  for (const primaryTemplate of Object.keys(PRIMARY_NOTE_TEMPLATES)) {
    for (const plan of ["", "Treatment discussed.", "Patient deferred deciding."]) {
      const result = composeEncounterNote({ ...fields, plan, notePlan: { primaryTemplate } });
      assert.equal(result.notePlan.primaryTemplate, primaryTemplate);
      assert.equal(result.note.split("Patient/caregiver agreement with the treatment plan is not documented in the source.").length - 1, 1);
      assert.ok(!result.note.includes("Patient/Caregiver agrees with treatment plan."));
    }
  }
});
