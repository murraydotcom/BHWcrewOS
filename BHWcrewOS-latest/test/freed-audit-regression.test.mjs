import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { assertClinicalAuditReport, parseClinicalAuditReport } from "../engine/clinical-audit.mjs";

const report = `CLOSURE VERDICT: Close after fixes below
Estimated fix time: 5 min
Recommended risk level: High
FIX BEFORE CLOSING (Critical + High)
1. [HIGH] Issue: Follow-up is incomplete | Location: Plan | Suggested fix: Clarify follow-up | Supporting source: BHW workflow review
STRENGTHEN (Moderate)
1. [MODERATE] Issue: Complete the laterality clarification
Location: Assessment
Suggested fix: Ask the provider which knee was evaluated
Supporting source: Current primary-source verification required
NOTE FOR FUTURE (Low)
None
COMPLETE
- Chief concern is present
CODING AS DOCUMENTED
CPT/HCPCS: 99213 | Exact evidence: "complete assessment of knee pain" | Location: Assessment | Basis: MDM
ICD-10-CM: M25.569
CODING AFTER CONFIRMED CHANGES (review only)
CPT/HCPCS: none
ICD-10-CM: M25.561 | Location: Assessment after fixes | Relationship: replaces M25.569
NEXT ACTION: Provider review`;

test("findings and coding evidence containing section words remain visible", () => {
  assertClinicalAuditReport(report);
  const audit = parseClinicalAuditReport(report);
  assert.equal(audit.findings.length, 2);
  assert.match(audit.findings[0].issue, /incomplete/);
  assert.match(audit.findings[1].issue, /Complete the laterality/);
  assert.deepEqual(audit.codingAsDocumented.cpt, ["99213"]);
  assert.deepEqual(audit.suggestedCodesAfterChanges.icd10, ["M25.561", "M25.569"]);
});

test("empty, generic, and truncated audit responses cannot become clean results", () => {
  for (const text of ["", "Everything looks good", report.split("NOTE FOR FUTURE")[0], report.replace("CODING AS DOCUMENTED", "MISSING CODING SECTION")]) {
    assert.throws(() => assertClinicalAuditReport(text), /incomplete or unreadable/);
  }
});

test("an explicitly clean complete audit is accepted without inventing findings", () => {
  const text = `CLOSURE VERDICT: Ready to close
FIX BEFORE CLOSING (Critical + High)
None
STRENGTHEN (Moderate)
None
NOTE FOR FUTURE (Low)
None
CODING AS DOCUMENTED
CPT/HCPCS: none
ICD-10-CM: none
CODING AFTER CONFIRMED CHANGES (review only)
None`;
  assertClinicalAuditReport(text);
  assert.equal(parseClinicalAuditReport(text).findings.length, 0);
});

test("unchanged CrewHQ audit inputs reuse the findings while a payer change runs a fresh audit", async () => {
  const app = readFileSync(new URL("../provider/workflow-app.mjs", import.meta.url), "utf8");
  const handlers = app.slice(app.indexOf("async function clinicalAuditInputHash("), app.indexOf("function composeReviewedNote("));
  const row = {
    id: "SYNTHETIC-AUDIT", payer: "Alterwood Medicare", note: "Synthetic knee pain evaluated and reviewed.",
    clinicalAudit: { rawReport: report, automationRunId: "synthetic-run", findings: [{ decision: "already_documented" }] },
  };
  const savedInputs = {};
  const messages = [];
  let requests = 0;
  const scope = {
    crypto, TextEncoder, structuredClone, row, analyzingId: "", activeTab: "", processingErrors: new Map(),
    normalizeClinicalAudit: (audit) => audit, sync() {}, readJson: () => savedInputs, sessionStorage: {},
    AUDIT_INPUTS_KEY: "test-inputs", reports: new Map(), analyzeNote() {}, parseClinicalAuditReport,
    WORKFLOW_STATUS: { AUDIT_REVIEW: "audit_review", NEEDS_CLARIFICATION: "needs_clarification" },
    showToast: (message) => messages.push(message), render() {}, log() {}, persist() {},
    cloudClient: { analyze() { requests++; throw new Error("Fresh audit requested"); } },
    noteAutosaveTimers: new Map(), noteEditingIds: new Set(), clearTimeout, async queueEncounterSave() {},
  };
  await runInNewContext(`${handlers}
    (async () => {
      readJson()[row.id] = { run: row.clinicalAudit.automationRunId, hash: await clinicalAuditInputHash(row) };
      await runEncounterAnalysis(row, { preserveResolvedAudit: true });
    })()`, scope);
  assert.equal(requests, 0);
  assert.deepEqual(row.clinicalAudit.findings, [{ decision: "already_documented" }]);
  assert.match(messages.at(-1), /inputs are unchanged/);
  row.payer = "CareFirst Medicare";
  await scope.runEncounterAnalysis(row, { preserveResolvedAudit: true });
  assert.equal(requests, 1);
});
