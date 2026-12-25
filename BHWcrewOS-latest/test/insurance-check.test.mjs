// Made-up patients and mocked services only: no Stedi or registry call leaves here.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";
const require = createRequire(import.meta.url);
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const hets = require("../netlify/functions/lib/hets-preventive.js"), coverage = require("../netlify/functions/lib/coverage-check.js");

const base = { bhwPatientId: "BHW0999", name: "Synthetic Patient", legalFirstName: "Synthetic", legalLastName: "Patient", dateOfBirth: "1950-01-02", medicareMbi: "1EG4TE5MK73", patientStatus: "active", coverageRecords: [{ coverageOrder: "secondary", payerName: "Maryland Medicaid", memberId: "SYNMCD" }, { coverageOrder: "primary", payerName: "Medicare" }] };
const sub = { name: { person: { firstName: "SYNTHETIC", lastName: "PATIENT" } }, dateOfBirth: "1950-01-02" };
const active = (benefits = {}, subscriber = sub) => ({ payerId: "CMS", errors: [], subscriber, plans: [{ name: "Plan", benefits: { statuses: [{ status: "ACTIVE_COVERAGE", service: { system: "STC", value: "30" } }], ...benefits } }] });
const ma = { contactFollowingEntityForInformation: [{ service: { system: "STC", value: "30" }, messages: ["MA Bill Option Code - C"], relatedEntities: [{ type: "PRIMARY_PAYER", name: { organization: "UNITEDHEALTHCARE" } }] }] };

function load({ patients = [base], answers = {}, session = { staffId: "synthetic" } } = {}) {
  const sent = [], cloud = [];
  const https = { request(options, callback) {
    let body = ""; const req = { on: () => req, setTimeout: () => req, write: (c) => { body += c; }, end() {
      const payload = body ? JSON.parse(body) : null; sent.push({ options, payload });
      const res = new EventEmitter(); res.statusCode = 200; callback(res);
      res.emit("data", JSON.stringify(answers[payload?.payerId] || { errors: [{ code: "75" }], items: [] })); res.emit("end"); } }; return req; } };
  const lib = { getSession: () => session, json: (statusCode, body) => ({ statusCode, body: JSON.stringify(body) }) };
  const cloudPatients = { cloudRequest: async (path, options) => { cloud.push({ path, body: options.body }); return {}; }, listCloudPatients: async () => patients, resolveMedicareMbi: (p) => p.medicareMbi || "", normalizeMedicareMbi: (v) => v, isValidMedicareMbi: () => true };
  const run = (path, extra = {}) => { const exports = {};
    vm.runInNewContext(read(path), { Buffer, exports, console: { log() {} }, URL, encodeURIComponent, setTimeout, process: { env: { STEDI_KEY_PREFIX: "synthetic-", STEDI_KEY_SUFFIX: "key" } },
      require: (id) => ({ https, "./_lib": lib, "./lib/cloud-patients": cloudPatients, "./lib/hets-preventive": hets, "./lib/coverage-check": coverage, ...extra })[id] }); return exports; };
  const { handler } = run("../netlify/functions/insurance-check.js", { "./stedi": run("../netlify/functions/stedi.js") });
  return { sent, cloud, post: async (body) => { const r = await handler({ httpMethod: "POST", headers: { "x-nf-client-connection-ip": "192.0.2.44" }, body: JSON.stringify(body) }); return { code: r.statusCode, ...JSON.parse(r.body) }; } };
}

test("one press checks Medicare, Medicaid and the named Advantage plan, and still updates the Medicare tracker", async () => {
  const h = load({ answers: { CMS: active(ma), YSPCP: active(), 87726: active({}, { ...sub, memberId: "SYN123" }) } });
  const r = await h.post({ patientId: "BHW0999" });
  assert.equal(r.code, 200); assert.equal(r.state, "active"); assert.equal(r.billFirst.memberId, "SYN123"); assert.equal(r.checksUsed, 3);
  assert.deepEqual(h.sent.map((c) => c.payload.payerId), ["CMS", "YSPCP", "87726"]);
  assert.ok(h.sent.every((c) => c.options.headers["X-Forwarded-For"] === "192.0.2.44"));
  assert.equal(h.cloud.length, 1); assert.equal(h.cloud[0].body.medicareAdvantagePlanName, "UNITEDHEALTHCARE");
});

test("an answer about someone else is not saved to this patient's tracker", async () => {
  const h = load({ answers: { CMS: active({}, { ...sub, dateOfBirth: "1961-06-06" }) } });
  const r = await h.post({ patientId: "BHW0999" });
  assert.equal(r.state, "mismatch"); assert.equal(h.cloud.length, 0);
});

test("nothing is sent for the practice record, a shared number, a closed record, a bad date or a signed-out user", async () => {
  for (const [options, body, code] of [[{}, { patientId: "BHW0000" }, 409], [{ patients: [base, { ...base, name: "Second Person" }] }, { patientId: "BHW0999" }, 409], [{ patients: [{ ...base, patientStatus: "deceased" }] }, { patientId: "BHW0999" }, 409], [{}, { patientId: "BHW0999", dos: "2026-02-30" }, 400], [{}, { patientId: "TMP-1" }, 400], [{ session: null }, { patientId: "BHW0999" }, 401]]) {
    const h = load(options); assert.equal((await h.post(body)).code, code); assert.equal(h.sent.length, 0);
  }
});

test("a payer-directory lookup carries the plan name and no patient details", async () => {
  const h = load({ patients: [{ ...base, medicareMbi: "", coverageRecords: [{ coverageOrder: "primary", payerName: "Mystery Plan", memberId: "SECRET1" }] }] });
  await h.post({ patientId: "BHW0999" });
  assert.equal(h.sent.length, 1); assert.match(h.sent[0].options.path, /payers\/search\?query=Mystery%20Plan/); assert.doesNotMatch(h.sent[0].options.path, /SECRET1|Synthetic|1950/);
});

const page = read("../bhw-front-desk.html");
function ui(fetcher, patient = { ctl: "BHW0999", name: "Synthetic Patient", dob: "1950-01-02" }) {
  const fields = new Map(), get = (id) => { if (!fields.has(id)) fields.set(id, { value: "", innerHTML: "", textContent: "", disabled: false, on: {}, addEventListener(t, f) { this.on[t] = f; } }); return fields.get(id); };
  const context = { document: { getElementById: get }, window: { lastPatient: patient }, crewFetch: fetcher, Date };
  vm.runInNewContext(page.match(/^const esc=.*$/m)[0] + "\n" + page.match(/^function fmtDate.*$/m)[0] + "\n" + page.slice(page.indexOf("const INSURANCE_API="), page.indexOf("/* patient lookup */")), context);
  return { get, context, press: () => get("ins-run").on.click(), html: () => get("ins-result").innerHTML };
}
const good = { patientId: "BHW0999", state: "active", headline: "Active: <b>Plan</b>", billFirst: { plan: "<img>", memberId: "SYN123", confirmed: true }, thenBill: [{ plan: "Maryland Medicaid" }], inactive: [{ plan: "Old Plan", ends: "2025-06-30" }], problems: [], notes: [], nextStep: "Match the member ID to the card.", dateOfService: "2026-12-25", checkedAt: "2026-12-25T15:00:00Z" };

test("the card says who to bill first, what ended and the next step, with payer text escaped", async () => {
  const u = ui(async () => Response.json(good)); await u.press();
  assert.match(u.html(), /Bill first[\s\S]*SYN123[\s\S]*Then[\s\S]*Maryland Medicaid[\s\S]*Not active[\s\S]*ended 06\/30\/2025[\s\S]*Match the member ID/);
  assert.doesNotMatch(u.html(), /<img>|<b>Plan/); assert.equal(u.get("ins-run").disabled, false);
});

test("a patient change mid-check hides the answer, and a wrong BHW number is refused", async () => {
  const u = ui(async () => { u.context.window.lastPatient = { ctl: "BHW0998", name: "Other" }; return Response.json(good); }); await u.press();
  assert.match(u.html(), /patient or date changed/); assert.doesNotMatch(u.html(), /SYN123/);
  const wrong = ui(async () => Response.json({ ...good, patientId: "BHW0998" })); await wrong.press();
  assert.match(wrong.html(), /different BHW number/); assert.doesNotMatch(wrong.html(), /SYN123/);
});

test("no patient, or a temporary number, makes no request", async () => {
  for (const patient of [undefined, { ctl: "TMP-1" }, { ctl: "BHW0000" }]) { let calls = 0; const u = ui(async () => { calls++; }, patient); if (!patient) u.context.window.lastPatient = undefined; await u.press(); assert.equal(calls, 0); assert.match(u.html(), /Look up a patient first/); }
});
