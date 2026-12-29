// Made-up patients only. The same panel file runs in CrewHQ and BHW RCM.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { insurancePanelHtml } from "../provider/insurance-check-panel.mjs";
import { createPatientRegistryClient } from "../provider/patient-registry-client.mjs";

const check = (extra = {}) => ({ id: "11111111-1111-4111-8111-111111111111", type: "coverage", checkedAt: "2026-12-28T15:00:00.000Z", checkedBy: "Sample Staff", reason: { label: "First saved check for this patient" }, hasDetails: true,
  result: { headline: "Active: Sample Plan", billFirst: { plan: "Sample Plan", memberId: "S1" }, thenBill: [], inactive: [] }, file: { status: "match", why: "This matches the Patient Registry, which now shows this check.", changes: [] }, decision: { action: "apply", auto: true }, canDecide: false, ...extra });

test("the registry shows the latest check with its plans, PDF and full answer", () => {
  const html = insurancePanelHtml({ checks: [check()] });
  for (const text of ["Active: Sample Plan", "Member ID S1", "12/28/2026", "Open the PDF", "What the insurer returned", "which now shows this check"]) assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /Yes, update/); assert.match(insurancePanelHtml({ checks: [] }), /No saved checks yet/);
});

test("a changed plan is asked about once, above an older check, and names are escaped", () => {
  const waiting = check({ decision: null, canDecide: true, file: { status: "waiting", why: "", changes: ["New: <b>Other</b> Plan."] } });
  const html = insurancePanelHtml({ checks: [waiting, check({ id: "2", result: { headline: "Older" } })], otherIdentity: 1 });
  assert.match(html, /Does the card match this\?[\s\S]*&lt;b&gt;Other[\s\S]*data-ins-answer="apply" data-ins-check="11111111[\s\S]*Past checks \(1\)[\s\S]*Older/); assert.match(html, /1 older check is saved under this number with a different name/);
  assert.equal(html.match(/data-ins-answer="apply"/g).length, 1);
});

test("both registry actions stay on the signed-in staff route, and the page loads the panel", async () => {
  const calls = [], storage = { getItem: () => "crew", removeItem() {} };
  const client = await createPatientRegistryClient(async (url, options) => { calls.push([url, JSON.parse(options.body), options.headers.Authorization]); return Response.json({ checks: [] }); }, storage);
  await client.insuranceChecks("list", { patientId: "BHW0999" });
  assert.deepEqual(calls, [["/.netlify/functions/insurance-records", { action: "list", patientId: "BHW0999" }, "Bearer crew"]]);
  const page = readFileSync(new URL("../provider/patient-registry-app.mjs", import.meta.url), "utf8"); assert.match(page, /id="insuranceChecksPanel"/); assert.match(page, /showInsuranceChecks\(\$\("insuranceChecksPanel"\), patient\)/);
});
