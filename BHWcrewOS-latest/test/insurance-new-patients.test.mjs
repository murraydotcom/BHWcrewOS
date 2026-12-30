// New people with no BHW number yet. Made-up people and mocked services only.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import crypto from "node:crypto";
import test from "node:test";
import vm from "node:vm";
import registryHandler from "../netlify/functions/patient-registry.mjs";
const require = createRequire(import.meta.url);
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const coverage = require("../netlify/functions/lib/coverage-check.js"), wellness = require("../netlify/functions/lib/medicare-wellness.js"), hets = require("../netlify/functions/lib/hets-preventive.js");
const ID = "TMP-20261229-0001", person = { bhwPatientId: ID, name: "Madeup Newcomer", legalFirstName: "Madeup", legalLastName: "Newcomer", dateOfBirth: "1950-01-02", medicareMbi: "1EG4TE5MK73", patientStatus: "prospective", coverageRecords: [] };
const answer = { payerId: "CMS", errors: [], subscriber: { name: { person: { firstName: "MADEUP", lastName: "NEWCOMER" } }, dateOfBirth: "1950-01-02" }, plans: [{ name: "Medicare", benefits: { statuses: [{ status: "ACTIVE_COVERAGE", service: { system: "STC", value: "30" } }] } }] };

function checkApi({ canSave = true } = {}) {
  const sent = [], cloud = [], lib = { getSession: () => ({ staffId: "s" }), json: (statusCode, body) => ({ statusCode, body: JSON.stringify(body) }) };
  const https = { request(options, callback) { let body = ""; const req = { on: () => req, setTimeout: () => req, write: (c) => { body += c; }, end() { sent.push(JSON.parse(body || "null")); const res = new EventEmitter(); res.statusCode = 200; callback(res); res.emit("data", JSON.stringify(sent.at(-1)?.payerId === "CMS" ? answer : { errors: [{ code: "75" }], items: [] })); res.emit("end"); } }; return req; } };
  const patients = { listCloudPatients: async () => [person], resolveMedicareMbi: (p) => p.medicareMbi, cloudRequest: async (path, options) => { cloud.push([options.method || "GET", path]); if (path.startsWith("/v1/insurance-checks?") && !canSave) throw Object.assign(new Error("old version"), { status: 400 }); return { check: { id: "saved-1" }, checks: [] }; } };
  const load = (path, extra = {}) => { const exports = {}, module = { exports }; vm.runInNewContext(read(path), { Buffer, exports, module, console: { log() {} }, encodeURIComponent, setTimeout, clearTimeout, process: { env: { STEDI_KEY_PREFIX: "synthetic-", STEDI_KEY_SUFFIX: "key" } }, require: (id) => ({ https, "./_lib": lib, "./cloud-patients": patients, "./lib/cloud-patients": patients, "./coverage-check": coverage, "./lib/coverage-check": coverage, "./lib/medicare-wellness": wellness, "./lib/hets-preventive": hets, "./lib/insurer-person": require("../netlify/functions/lib/insurer-person.js"), "./lib/insurance-discovery": {}, ...extra })[id] }); return module.exports; };
  const save = load("../netlify/functions/lib/insurance-check-save.js"), stedi = load("../netlify/functions/stedi.js", { "./lib/insurance-check-save": save }), check = load("../netlify/functions/insurance-check.js", { "./stedi": stedi, "./lib/insurance-check-save": save });
  const post = async (handler, body) => { const r = await handler({ httpMethod: "POST", headers: {}, body: JSON.stringify(body) }); return { code: r.statusCode, ...JSON.parse(r.body) }; };
  return { sent, cloud, check: (body) => post(check.handler, body), stedi: (body) => post(stedi.handler, body) };
}

test("a new person's check runs and saves under their temporary number, and leaves the BHW-numbered tracker alone", async () => {
  const h = checkApi(), r = await h.check({ patientId: ID }); assert.equal(r.code, 200); assert.equal(r.saved.check.id, "saved-1"); assert.equal(r.wellness.sentToCareManagement, false);
  assert.deepEqual(h.cloud, [["GET", `/v1/insurance-checks?bhwPatientId=${ID}`], ["POST", "/v1/insurance-checks"]]);
  assert.equal((await h.stedi({ action: "batch-preview" })).total, 0);
});

test("no insurer is asked for a new person while their check can't be saved", async () => {
  const h = checkApi({ canSave: false }), r = await h.check({ patientId: ID }); assert.equal(r.code, 503); assert.match(r.error, /no insurer was asked/); assert.equal(h.sent.length, 0);
  assert.equal((await h.check({ patientId: "TMP-1" })).code, 400); assert.equal(h.sent.length, 0);
});

function desk(reply) {
  const page = read("../bhw-front-desk.html"), els = new Map(), calls = [], chosen = [];
  const $ = (id) => { if (!els.has(id)) els.set(id, { value: "", textContent: "", innerHTML: "", disabled: false, on: {}, addEventListener(t, f) { this.on[t] = f; } }); return els.get(id); };
  const context = { $, crewFetch: async (url, options) => { calls.push([url, JSON.parse(options.body)]); return reply(calls.length); }, selectPatient: async (id) => { chosen.push(id); }, Date };
  vm.runInNewContext(`${page.match(/^const esc=.*$/m)[0]}\n${page.match(/^function fmtDate.*$/m)[0]}\n${page.slice(page.indexOf("/* Add a person who has no BHW number yet"), page.indexOf("$('go').addEventListener('click',lookup);"))}`, context);
  const fill = (values = {}) => Object.entries({ first: "Madeup Ann", last: "New-Comer", dob: "1950-01-02", payer: "Aetna", member: "A1", mbi: "", ...values }).forEach(([key, value]) => { $(`np-${key}`).value = value; });
  return { $, calls, chosen, fill, add: () => $("np-add").on.click(), press: (selector, dataset = {}) => $("np-note").on.click({ target: { closest: (q) => q === selector ? { dataset } : null } }) };
}
const settle = () => new Promise((resolve) => setTimeout(resolve));

test("Front Desk adds a new person, chooses them, and leaves the paid check to its own button", async () => {
  const d = desk(() => Response.json({ ok: true, id: ID, bhwId: ID })); await d.add(); assert.equal(d.calls.length, 0); assert.match(d.$("np-note").textContent, /Enter the legal first name/);
  d.fill(); await d.add(); assert.equal(d.calls.length, 1); assert.equal(d.calls[0][0], "/.netlify/functions/action");
  assert.deepEqual([d.calls[0][1].action, d.calls[0][1].legalFirstName, d.calls[0][1].legalLastName, d.calls[0][1].force], ["patient-create", "Madeup Ann", "New-Comer", false]);
  assert.deepEqual(d.chosen, [ID]); assert.match(d.$("np-note").textContent, /Press Check insurance\./); assert.equal(d.$("np-first").value, "");
});

test("a likely match is shown before anyone is added", async () => {
  const d = desk((n) => Response.json(n === 1 ? { duplicates: [{ id: "BHW0123", bhwId: "BHW0123", name: "<b>Madeup", dob: "1950-01-02" }] } : { ok: true, id: ID })); d.fill(); await d.add();
  assert.match(d.$("np-note").innerHTML, /Is it one of these\?[\s\S]*&lt;b&gt;Madeup[\s\S]*BHW0123[\s\S]*None of these/); assert.deepEqual(d.chosen, []);
  d.press("[data-np-new]"); await settle(); await settle(); assert.equal(d.calls[1][1].force, true); assert.deepEqual(d.chosen, [ID]);
  const exact = desk(() => Response.json({ error: "exists", duplicates: [{ id: "BHW0123", bhwId: "BHW0123", name: "Madeup" }] }, { status: 409 })); exact.fill(); await exact.add(); assert.doesNotMatch(exact.$("np-note").innerHTML, /None of these/);
  exact.press("[data-np-use]", { npUse: "BHW0123" }); await settle(); assert.deepEqual(exact.chosen, ["BHW0123"]);
});

test("the registry page links a BHW number through the service that compares name and birth date", async () => {
  const env = { SESSION_SECRET: "s", CREWHQ_CLOUD_TOKEN_SECRET: "c", RCM_CLOUD_API_URL: "https://registry.example.test" }, oldFetch = globalThis.fetch, oldNetlify = globalThis.Netlify, calls = [];
  const payload = Buffer.from(JSON.stringify({ staffId: "s", exp: Date.now() + 60000 })).toString("base64url"), token = `${payload}.${crypto.createHmac("sha256", "s").update(payload).digest("base64url")}`;
  globalThis.Netlify = { env: { get: (name) => env[name] } }; globalThis.fetch = async (url, options) => { calls.push([url, options.method, JSON.parse(options.body)]); return Response.json({ ok: false, error: "BHW0777 is on a record with a different name or birth date. Nothing was linked." }, { status: 409 }); };
  try {
    const post = async (body) => { const r = await registryHandler(new Request("https://crewhq.example/x", { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: JSON.stringify(body) })); return { status: r.status, ...await r.json() }; };
    const refused = await post({ action: "link-number", temporaryPatientId: ID, bhwPatientId: "BHW0777" }); assert.equal(refused.status, 409); assert.match(refused.error, /Nothing was linked/);
    assert.deepEqual(calls, [[`https://registry.example.test/v1/prospective-patients/${ID}/promote`, "POST", { bhwPatientId: "BHW0777" }]]);
    for (const body of [{ temporaryPatientId: "BHW0001", bhwPatientId: "BHW0777" }, { temporaryPatientId: ID, bhwPatientId: "BHW0000" }]) assert.equal((await post({ action: "link-number", ...body })).status, 400);
    assert.equal(calls.length, 1);
  } finally { globalThis.fetch = oldFetch; globalThis.Netlify = oldNetlify; }
});
