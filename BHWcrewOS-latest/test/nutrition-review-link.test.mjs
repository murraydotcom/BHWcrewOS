import assert from "node:assert/strict";
import test from "node:test";
import { nutritionHandoffTarget } from "../provider/nutrition-health-core-handoff.mjs";

const origin = "https://health-core-ehr.example.run.app";

test("BHW0000 opens Health Core whether or not the switch is on", () => {
  assert.equal(nutritionHandoffTarget({ origin, patientId: "BHW0000" }).href, `${origin}/nutrition-intelligence.html?patient=BHW0000`);
});

test("a real patient stays on the registry while the switch is off", () => {
  const target = nutritionHandoffTarget({ origin, patientId: "BHW9990" });
  assert.equal(target.href, "patient-registry.html");
  assert.equal(target.patientId, "");
});

test("a real patient opens Health Core with their own BHW number when the switch is on", () => {
  const target = nutritionHandoffTarget({ origin, patientId: "bhw9990", realPatientsEnabled: true });
  assert.equal(target.href, `${origin}/nutrition-intelligence.html?patient=BHW9990`);
  assert.equal(target.mode, "real");
});

test("anything that isn't exactly BHW#### stays on the registry", () => {
  for (const patientId of ["TMP-485119596396", "BHWA0187", "BHW99901", "BHW9990&x=1", ""]) {
    assert.equal(nutritionHandoffTarget({ origin, patientId, realPatientsEnabled: true }).href, "patient-registry.html", patientId);
  }
});
