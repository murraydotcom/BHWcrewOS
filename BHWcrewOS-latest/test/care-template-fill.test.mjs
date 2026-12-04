import assert from "node:assert/strict";
import test from "node:test";
import { buildTemplateFill } from "../engine/care-template-fill.mjs";

// Only the reserved synthetic patient is used here.
function row(program, billingPath, extra = {}) {
  return {
    id: `log-${program}`,
    bhwPatientId: "BHW0000",
    program,
    serviceMonth: "2026-11-01",
    minutes: 0,
    icd: "E11.9; I10",
    activities: `${program} synthetic activity`,
    lastContact: "2026-11-20",
    billingReadinessEvidence: {
      billingPath,
      assignedPerson: "Synthetic Coordinator",
      consentDate: "2026-09-02",
      initiatingVisitStatus: "complete",
      initiatingVisitDate: "2026-09-01",
    },
    ...extra,
  };
}

test("a patient's logged month fills the template's programs, codes, minutes and conditions", () => {
  const plan = buildTemplateFill([
    row("APCM", "G0557"),
    row("BHI", "G0570", { minutes: 22, icd: "F41.1" }),
    row("RPM", "99454", { billingReadinessEvidence: { billingPath: "99454", deviceDataDays: 18 } }),
    { ...row("CCM", "99490"), bhwPatientId: "BHW9999" },
  ], { serviceMonth: "2026-11", bhwPatientId: "BHW0000" });

  assert.equal(plan.rowCount, 3);
  assert.deepEqual([...plan.checks].sort(), ["prog-apcm", "prog-bhi", "prog-rpm", "rpm-99454"]);
  assert.deepEqual([...plan.radios].sort(), ["bhi570", "code557", "init-done"]);
  assert.equal(plan.fields.svcmonth, "11/2026");
  assert.equal(plan.fields["consent-date"], "2026-09-02");
  assert.equal(plan.fields["initvisit-date"], "2026-09-01");
  assert.equal(plan.fields["rpm-txdays"], "18");
  assert.deepEqual(plan.tables.conditionsTable.map((values) => values[1]), ["E11.9", "I10", "F41.1"]);
  assert.equal(plan.tables.ccmConditionsTable.length, 0);
  assert.deepEqual(plan.tables.commLogTable[1], ["2026-11-20", "BHI · 22 min", "Synthetic Coordinator", "BHI synthetic activity"]);
  assert.match(plan.notFromLog.join(" "), /condition names/);
});

test("CCM fills its own condition table, code boxes and minutes", () => {
  const plan = buildTemplateFill([row("CCM", "99490 + 99439", { minutes: 45 })], { serviceMonth: "2026-11", bhwPatientId: "BHW0000" });
  assert.ok(plan.checks.includes("ccm-99490"));
  assert.ok(plan.checks.includes("ccm-99439"));
  assert.equal(plan.fields["ccm-minutes"], "45");
  assert.equal(plan.tables.ccmConditionsTable.length, 2);
});

test("no rows for the month says so; a missing patient or month is refused", () => {
  const plan = buildTemplateFill([row("CCM", "99490")], { serviceMonth: "2026-10", bhwPatientId: "BHW0000" });
  assert.equal(plan.rowCount, 0);
  assert.throws(() => buildTemplateFill([], { serviceMonth: "2026-11", bhwPatientId: "" }), /Patient Registry record/);
  assert.throws(() => buildTemplateFill([], { serviceMonth: "", bhwPatientId: "BHW0000" }), /service month/);
});
