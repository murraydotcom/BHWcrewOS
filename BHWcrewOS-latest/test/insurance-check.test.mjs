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

function load({ patients = [base], answers = {}, session = { staffId: "synthetic" }, saving } = {}) {
  const sent = [], cloud = [];
  const https = { request(options, callback) {
    let body = ""; const req = { on: () => req, setTimeout: () => req, write: (c) => { body += c; }, end() {
      const payload = body ? JSON.parse(body) : null; sent.push({ options, payload });
      const res = new EventEmitter(); res.statusCode = 200; callback(res);
      res.emit("data", JSON.stringify(answers[payload?.payerId] || { errors: [{ code: "75" }], items: [] })); res.emit("end"); } }; return req; } };
  const lib = { getSession: () => session, json: (statusCode, body) => ({ statusCode, body: JSON.stringify(body) }) };
  const cloudPatients = { cloudRequest: async (path, options) => { cloud.push({ path, body: options.body }); if (path === "/v1/insurance-checks") return saving ? saving() : { check: { id: "saved-1" } }; return {}; }, listCloudPatients: async () => patients, resolveMedicareMbi: (p) => p.medicareMbi || "", normalizeMedicareMbi: (v) => v, isValidMedicareMbi: () => true };
  const run = (path, extra = {}) => { const exports = {};
    vm.runInNewContext(read(path), { Buffer, exports, console: { log() {} }, URL, encodeURIComponent, setTimeout, clearTimeout, process: { env: { STEDI_KEY_PREFIX: "synthetic-", STEDI_KEY_SUFFIX: "key" } },
      require: (id) => ({ https, "./_lib": lib, "./lib/cloud-patients": cloudPatients, "./lib/hets-preventive": hets, "./lib/coverage-check": coverage, "./lib/medicare-wellness": require("../netlify/functions/lib/medicare-wellness.js"), "./lib/insurer-person": require("../netlify/functions/lib/insurer-person.js"), "./lib/insurance-discovery": {}, ...extra })[id] }); return exports; };
  const keep = { module: {} };
  vm.runInNewContext(read("../netlify/functions/lib/insurance-check-save.js"), { ...keep, console: { log() {} }, setTimeout, clearTimeout, require: (id) => ({ "./cloud-patients": cloudPatients, "./coverage-check": coverage })[id] });
  const stedi = run("../netlify/functions/stedi.js", { "./lib/insurance-check-save": keep.module.exports });
  const { handler } = run("../netlify/functions/insurance-check.js", { "./stedi": stedi, "./lib/insurance-check-save": keep.module.exports });
  return { sent, cloud, medicare: async (body) => { const r = await stedi.handler({ httpMethod: "POST", headers: {}, body: JSON.stringify(body) }); return { code: r.statusCode, ...JSON.parse(r.body) }; }, post: async (body) => { const r = await handler({ httpMethod: "POST", headers: { "x-nf-client-connection-ip": "192.0.2.44" }, body: JSON.stringify(body) }); return { code: r.statusCode, ...JSON.parse(r.body) }; } };
}

test("one press checks Medicare, Medicaid and the named Advantage plan, and still updates the Medicare tracker", async () => {
  const h = load({ answers: { CMS: active(ma), YSPCP: active(), 87726: active({}, { ...sub, memberId: "SYN123" }) } });
  const r = await h.post({ patientId: "BHW0999" });
  assert.equal(r.code, 200); assert.equal(r.state, "active"); assert.equal(r.billFirst.memberId, "SYN123"); assert.equal(r.checksUsed, 3);
  assert.deepEqual(h.sent.map((c) => c.payload.payerId), ["CMS", "YSPCP", "87726"]);
  assert.ok(h.sent.every((c) => c.options.headers["X-Forwarded-For"] === "192.0.2.44"));
  assert.deepEqual(h.cloud.map((c) => c.path), ["/v1/panel/profiles", "/v1/insurance-checks"]); assert.equal(h.cloud[0].body.medicareAdvantagePlanName, "UNITEDHEALTHCARE");
  const saved = h.cloud[1].body; assert.equal(r.saved.check.id, "saved-1"); assert.equal(saved.app, "CrewHQ Front Desk"); assert.deepEqual({ ...saved.identity }, { first: "Synthetic", last: "Patient", dob: "1950-01-02" });
  assert.equal(saved.result.billFirst.kind, "medicare-advantage"); assert.equal(saved.result.billFirst.personConfirmed, true); assert.equal(saved.result.thenBill[0].payerId, "YSPCP");
});

test("both apps ask Medicare for the same services", () => {
  assert.deepEqual(require("../netlify/functions/lib/medicare-wellness.js").MEDICARE_SERVICES.map((s) => ({ ...s })), hets.HETS_MEDICARE_SERVICE_BUNDLE.map((s) => ({ ...s })));
});

const soon = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const awv = { limitations: [{ service: { system: "HCPCS", value: "G0439" }, dates: { benefit: { start: soon(60) } } }] };
test("a check for a coming visit sends the wellness dates to Care Management and leaves today's coverage alone", async () => {
  const h = load({ answers: { CMS: active(awv) } }), r = await h.post({ patientId: "BHW0999", dos: soon(20) });
  const profile = h.cloud.find((c) => c.path === "/v1/panel/profiles").body;
  assert.equal(profile.awvNextEligibleDate, soon(60)); assert.equal(profile.awvStatus, "Upcoming"); assert.ok(!("coverage" in profile) && !("coverageCheckedAt" in profile));
  assert.equal(r.wellness.next, soon(60)); assert.equal(r.wellness.sentToCareManagement, true); assert.equal(h.sent.filter((c) => c.payload?.payerId === "CMS").length, 1, "one paid Medicare check");
  const past = load({ answers: { CMS: active(awv) } }); assert.equal((await past.post({ patientId: "BHW0999", dos: soon(-20) })).wellness.sentToCareManagement, false); assert.ok(!past.cloud.some((c) => c.path === "/v1/panel/profiles"));
});

test("a paid answer is still shown when saving fails, and says it wasn't saved", async () => {
  const down = load({ answers: { CMS: active() }, saving: () => { throw Object.assign(new Error("secret detail"), { status: 500 }); } }), r = await down.post({ patientId: "BHW0999" });
  assert.equal(r.state, "active"); assert.equal(r.saved.check, null); assert.match(r.saved.note, /not saved/); assert.doesNotMatch(r.saved.note, /secret/);
  const early = load({ answers: { CMS: active() }, saving: () => { throw Object.assign(new Error("not found"), { status: 404 }); } }), before = await early.post({ patientId: "BHW0999" });
  assert.equal(before.state, "active"); assert.match(before.saved.note, /^Saving isn't turned on yet/); assert.ok(early.cloud.some((c) => c.path === "/v1/panel/profiles"), "wellness dates still go to Care Management");
  const silent = load({ patients: [{ ...base, medicareMbi: "", coverageRecords: [] }] }), none = await silent.post({ patientId: "BHW0999" });
  assert.match(none.saved.note, /No insurer answered/); assert.equal(silent.cloud.length, 0);
});

test("saved checks: staff only, right shapes, and server faults stay plain", async () => {
  const calls = [], id = "11111111-1111-4111-8111-111111111111";
  const make = (session, reply) => { const exports = {}; vm.runInNewContext(read("../netlify/functions/insurance-records.js"), { exports, require: (name) => name === "./_lib" ? { getSession: () => session, json: (statusCode, body) => ({ statusCode, body: JSON.stringify(body) }) } : { cloudRequest: async (path, options) => { calls.push([path, options.method || "GET", options.body]); return reply(); } } }); return async (body) => { const r = await exports.handler({ httpMethod: "POST", body: JSON.stringify(body) }); return { code: r.statusCode, ...JSON.parse(r.body) }; }; };
  const ok = make({ staffId: "s" }, () => ({ bhwPatientId: "BHW0999", checks: [], otherIdentity: 0, insurers: [], note: "Providers only.", name: "a.pdf", base64: "JVBERg==", check: { id } }));
  assert.equal((await ok({ action: "list", patientId: "bhw0999" })).patientId, "BHW0999"); assert.equal((await ok({ action: "pdf", checkId: id })).name, "a.pdf"); assert.deepEqual(await ok({ action: "details", checkId: id }), { code: 200, insurers: [], note: "Providers only." }); assert.equal((await ok({ action: "decide", checkId: id, answer: "apply" })).check.id, id);
  assert.deepEqual(calls.map((c) => c.slice(0, 2)), [["/v1/insurance-checks?bhwPatientId=BHW0999", "GET"], [`/v1/insurance-checks/${id}/pdf`, "GET"], [`/v1/insurance-checks/${id}/details`, "GET"], [`/v1/insurance-checks/${id}/decision`, "POST"]]);
  for (const body of [{ action: "list", patientId: "BHW0000" }, { action: "pdf", checkId: "../patients" }, { action: "decide", checkId: id, answer: "delete" }, { action: "other", checkId: id }]) assert.equal((await ok(body)).code, 400);
  assert.equal(calls.length, 4); assert.equal((await make(null, () => ({}))({ action: "list", patientId: "BHW0999" })).code, 401);
  const broken = await make({ staffId: "s" }, () => { throw Object.assign(new Error("internal"), { status: 500 }); })({ action: "list", patientId: "BHW0999" }); assert.equal(broken.code, 502); assert.doesNotMatch(broken.error, /internal/);
  const early = await make({ staffId: "s" }, () => { throw Object.assign(new Error("not found"), { status: 404 }); })({ action: "list", patientId: "BHW0999" }); assert.match(early.error, /^Saving isn't turned on yet/);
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
  const context = { document: { getElementById: get, querySelectorAll: () => [], dispatchEvent() {} }, CustomEvent, window: { lastPatient: patient }, crewFetch: fetcher, Date };
  vm.runInNewContext(page.match(/^const esc=.*$/m)[0] + "\n" + page.match(/^function fmtDate.*$/m)[0] + "\n" + page.slice(page.indexOf("const INSURANCE_API="), page.indexOf("/* patient lookup */")), context);
  return { get, context, press: () => get("ins-run").on.click(), saved: () => get("ins-saved").innerHTML, answer: (a) => get("insurance-verification").on.click({ target: { closest: (q) => q === "[data-ins-answer]" ? { dataset: { insAnswer: a } } : null } }), html: () => get("ins-result").innerHTML };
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

const waiting = { id: "11111111-1111-4111-8111-111111111111", canDecide: true, decision: null, reason: { label: "Change of insurance" }, file: { status: "waiting", why: "", notBefore: "", changes: ["New: <i>Plan</i>."] } };
test("the card says it was saved, shows the change and updates the file only when staff press yes", async () => {
  const sent = [], u = ui(async (url, options) => { const body = JSON.parse(options.body); sent.push([url, body]); return Response.json(url.endsWith("insurance-records") ? { check: { ...waiting, canDecide: false, decision: { action: body.answer } } } : { ...good, wellness: { status: "Upcoming", next: "2027-02-01", sentToCareManagement: true }, saved: { check: waiting } }); });
  await u.press();
  assert.match(u.saved(), /covered from 02\/01\/2027\. Sent to Care Management[\s\S]*Saved to the patient’s record[\s\S]*Open the PDF[\s\S]*Does the card match this\?[\s\S]*&lt;i&gt;Plan[\s\S]*Yes, update the file[\s\S]*No, keep the file/); assert.equal(sent.length, 1);
  await u.answer("apply"); await new Promise((r) => setTimeout(r)); assert.deepEqual(sent[1][1], { action: "decide", checkId: waiting.id, answer: "apply" });
  assert.match(u.saved(), /Patient Registry is updated/); assert.doesNotMatch(u.saved(), /Yes, update/);
});

test("no buttons for a plan that hasn't started, a billing question or an unsaved check", async () => {
  for (const [saved, text] of [[{ check: { ...waiting, canDecide: false, file: { ...waiting.file, notBefore: "2027-01-01" } } }, /starts 01\/01\/2027/], [{ check: { ...waiting, canDecide: false, file: { ...waiting.file, status: "billing", why: "Billing confirms the order." } } }, /Billing confirms/], [{ check: null, note: "Not saved." }, /Not saved/]]) {
    const u = ui(async () => Response.json({ ...good, saved })); await u.press(); assert.match(u.saved(), text); assert.doesNotMatch(u.saved(), /Yes, update/);
  }
});

test("the insurers' whole answers go to the record and not to the screen", async () => {
  const oddity = { ...active(ma), surpriseFromPayer: "KEEP-ME" }, h = load({ answers: { CMS: oddity, YSPCP: active(), 87726: active({}, { ...sub, memberId: "SYN123", additionalInformation: { group: { number: "G-77" } } }) } });
  const r = await h.post({ patientId: "BHW0999" }), record = h.cloud.find((c) => c.path === "/v1/insurance-checks").body;
  const kept = JSON.parse(require("node:zlib").gunzipSync(Buffer.from(record.fullAnswers, "base64")).toString());
  assert.deepEqual(kept.map((a) => a.payer).sort(), ["Maryland Medicaid", "Medicare", "UnitedHealthcare"]); assert.deepEqual(kept.find((a) => a.payerId === "CMS").data, oddity);
  assert.equal(record.result.billFirst.groupNumber, "G-77"); assert.doesNotMatch(JSON.stringify(r), /KEEP-ME|fullAnswers|"answers"/);
});

test("each screening reaches Care Management as one row with its dates", async () => {
  const service = { system: "HCPCS", value: "77067" }, entry = (extra) => ({ service, ...extra });
  const h = load({ answers: { CMS: active({ deductible: [entry({ amount: "0" })], coInsurance: [entry({ percent: "0" })], benefitDescription: [entry({ dates: { benefit: { start: "2027-03-01" } } }), entry({ dates: { benefit: { start: "2027-03-01" } } }), { service: { system: "HCPCS", value: "90677" }, dates: { service: { start: "2024-10-03" } } }, { service: { system: "HCPCS", value: "G0180" }, dates: { service: { start: "2024-05-02" } } }] }) } });
  await h.post({ patientId: "BHW0999" });
  const rows = h.cloud.find((c) => c.path === "/v1/panel/profiles").body.preventiveServices;
  assert.deepEqual(rows.map((r) => [r.code, r.dates.map((d) => d.date)]), [["77067", ["2027-03-01"]], ["90677", ["2024-10-03"]]]);
});

test("the Medicare-only check goes on the patient's record too, and the whole answer stays off the screen", async () => {
  const h = load({ answers: { CMS: active(awv, { ...sub, memberId: "1EG4TE5MK73" }) } }), r = await h.medicare({ action: "check", patientId: "BHW0999" });
  assert.equal(r.code, 200); assert.equal(r.saved.check.id, "saved-1"); assert.ok(!("answer" in r)); assert.equal(h.sent.length, 1, "one paid check");
  const record = h.cloud.find((c) => c.path === "/v1/insurance-checks").body;
  assert.equal(record.type, "single"); assert.equal(record.result.billFirst.kind, "original-medicare"); assert.equal(record.result.billFirst.personConfirmed, true); assert.equal(record.wellness.next, soon(60)); assert.ok(record.fullAnswers);
  const named = load({ answers: { CMS: active(ma) } }); await named.medicare({ action: "check", patientId: "BHW0999" });
  assert.equal(named.cloud.find((c) => c.path === "/v1/insurance-checks").body.result.billFirst.confirmed, false, "the plan Medicare names isn't confirmed by Medicare alone");
  const other = load({ answers: { CMS: active({}, { ...sub, dateOfBirth: "1971-07-07" }) } }), wrong = await other.medicare({ action: "check", patientId: "BHW0999" });
  assert.equal(wrong.error, "Different person"); assert.ok(!("answer" in wrong)); assert.equal(other.cloud.length, 0);
});

test("Maryland Medicaid is asked for a patient without it on file only when staff tick it", async () => {
  const one = { ...base, medicareMbi: "", coverageRecords: [{ coverageOrder: "primary", payerName: "Aetna", memberId: "SYN1" }] }, answers = { 60054: active({}, { ...sub, memberId: "SYN1" }), YSPCP: active({}, { ...sub, memberId: "SYNMCD" }) };
  const plain = load({ patients: [one], answers }); await plain.post({ patientId: "BHW0999" }); assert.deepEqual(plain.sent.map((c) => c.payload.payerId), ["60054"]);
  const odd = load({ patients: [one], answers }); await odd.post({ patientId: "BHW0999", askMedicaid: "yes" }); assert.equal(odd.sent.length, 1);
  const ticked = load({ patients: [one], answers }), r = await ticked.post({ patientId: "BHW0999", askMedicaid: true });
  assert.deepEqual(ticked.sent.map((c) => c.payload.payerId), ["60054", "YSPCP"]); assert.equal(r.billFirst.payer, "Aetna"); assert.equal(r.thenBill[0].payer, "Maryland Medicaid");
  const already = load({ patients: [base], answers }); await already.post({ patientId: "BHW0999", askMedicaid: true }); assert.equal(already.sent.filter((c) => c.payload.payerId === "YSPCP").length, 1, "one paid Medicaid check, not two");
  const full = { ...one, coverageRecords: ["Aetna", "Cigna", "Humana"].map((payerName, i) => ({ coverageOrder: ["primary", "secondary", "other"][i], payerName, memberId: `S${i}` })) };
  const three = load({ patients: [full], answers }), t = await three.post({ patientId: "BHW0999", askMedicaid: true }); assert.ok(!three.sent.some((c) => c.payload?.payerId === "YSPCP")); assert.match(t.notes.join(" "), /Medicaid wasn't asked/);
});
