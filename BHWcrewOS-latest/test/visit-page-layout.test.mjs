import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { visitSafetyStrip } from "../engine/visit-safety-strip.mjs";

// Made-up visits for the synthetic patient BHW0000 only.
const finding = (severity, decision = "pending") => ({ id: `f-${severity}`, severity, issue: "Made-up finding", decision });
const audited = (findings = []) => ({ status: "complete", rawReport: "Made-up report", findings });
const visit = (extra = {}) => ({
  id: "ENC-SYNTH-LAYOUT", bhwPatientId: "BHW0000", note: "Made-up note.", codes: ["99213"],
  clinicalAudit: audited(), codingRecommendations: [], medicationEpaCases: [], ...extra,
});
const labels = (...args) => visitSafetyStrip(...args).items.map((item) => item.label);

test("nothing reads as clear until the audit has run", () => {
  assert.deepEqual(labels(visit({ clinicalAudit: null })), ["Audit needed", "Coding not checked", "No open PA"]);
  assert.equal(visitSafetyStrip(visit({ clinicalAudit: null })).message, "");
  assert.deepEqual(labels(visit(), { auditRunning: true }).slice(0, 2), ["Audit running", "Coding not checked"]);
});

test("a clean visit says nothing blocks sign-off, and a signed visit says so", () => {
  assert.deepEqual(labels(visit()), ["Audit clear", "Coding clear", "No open PA"]);
  assert.equal(visitSafetyStrip(visit()).message, "Nothing is blocking provider sign-off.");
  assert.equal(visitSafetyStrip(visit({ providerApproved: true })).message, "Provider sign-off is saved.");
  assert.equal(visitSafetyStrip(visit({ codes: [] })).message, "");
  assert.equal(visitSafetyStrip(visit({ note: " " })).message, "");
});

test("findings that need a decision are not called clear", () => {
  assert.equal(labels(visit({ clinicalAudit: audited([finding("high")]) }))[0], "1 required fix");
  assert.equal(labels(visit({ clinicalAudit: audited([finding("low")]) }))[0], "1 finding to review");
  assert.equal(labels(visit({ clinicalAudit: audited([finding("high", "dismissed")]) }))[0], "Audit clear");
});

test("prior authorizations say what is overdue, waiting on staff or due for renewal", () => {
  const cases = [
    { id: "a", medicationName: "fluoxetine", status: "ready_for_staff", nextActionAt: "2099-01-01T00:00:00Z" },
    { id: "b", medicationName: "bupropion", status: "pending", nextActionAt: "2020-01-01T00:00:00Z" },
  ];
  const [, , pa] = visitSafetyStrip(visit({ medicationEpaCases: cases }), { renewals: 1 }).items;
  assert.equal(pa.label, "PA: 2 open · 1 overdue · 1 for staff · 1 to renew");
  assert.equal(pa.level, "overdue");
});

test("unreviewed source warnings show and hold back the sign-off message", () => {
  const strip = visitSafetyStrip(visit({ noteDraftMeta: { warnings: ["Made-up warning"], warningsResolved: false } }));
  assert.equal(strip.items.at(-1).label, "Source warnings to review");
  assert.equal(strip.message, "");
  assert.equal(labels(visit({ noteDraftMeta: { warnings: ["Made-up warning"], warningsResolved: true } })).length, 3);
});

test("the page keeps every field it saves from, and opens closed sections when they are needed", () => {
  const page = readFileSync(new URL("../provider/workflow-app.mjs", import.meta.url), "utf8");
  const detail = page.slice(page.indexOf("function renderDetail()"), page.indexOf("function renderClinicalAudit("));
  for (const id of ["dStatus", "dOwner", "dCodes", "dDiagnoses", "dTranscript", "dNote", "dMedications", "dOrders", "dReferrals", "dFollowUp", "dInstructions", "dPendingResults", "dReturnPrecautions"]) {
    assert.equal(detail.split(`id="${id}"`).length, 2, `${id} appears once`);
  }
  assert.match(page, /openByDefault = !hasNote\(row\) \|\| structuring \|\| \(warnings\.length > 0 && !warningsResolved\)/);
  assert.match(page, /openSection\(row, "source"\);\s+\$\("dTranscript"\)\.focus\(\)/);
});

test("the right column ends with room for the floating buttons", () => {
  const html = readFileSync(new URL("../provider/workflow.html", import.meta.url), "utf8");
  const space = Number(html.match(/\.detail-rail\{position:sticky[^}]*padding-bottom:(\d+)px/)?.[1] || 0);
  assert.ok(space >= 120, "the floating buttons take up about 120px at the bottom right");
});
