// Made-up patients only. Nothing here contacts an insurer.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { createInsuranceToConfirm, insuranceToConfirmHtml } from "../provider/insurance-to-confirm.mjs";

const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const row = (extra = {}) => ({ id: "11111111-1111-4111-8111-111111111111", bhwPatientId: "BHW0999", first: "Madeup", last: "Sample", dateOfBirth: "1950-01-02", checkedAt: "2026-12-28T15:00:00.000Z", checkedBy: "Sample Staff", headline: "Active: Sample Plan", changes: ["New: Sample Plan, member ID S1."], notBefore: "", state: "answer", ...extra });

test("each row names the person and the next step, with the ones staff can answer first", () => {
  const html = insuranceToConfirmHtml({ waiting: [row({ state: "later", notBefore: "2027-02-01", bhwPatientId: "BHW0901" }), row({ state: "billing", bhwPatientId: "BHW0902" }), row({ state: "check-again", bhwPatientId: "BHW0903" }), row({ last: "<i>Sample</i>" })] });
  assert.deepEqual([...html.matchAll(/data-ins-open="([^"]+)"/g)].map((m) => m[1]), ["BHW0999", "BHW0903", "BHW0902", "BHW0901"]);
  for (const text of ["Insurance to confirm (4)", "&lt;i&gt;Sample&lt;/i&gt;, Madeup", "01/02/1950", "New: Sample Plan, member ID S1.", "Compare with the card", "Check insurance again", "Billing confirms", "starts 02/01/2027", "12/28/2026 by Sample Staff"]) assert.ok(html.includes(text), text);
  assert.match(insuranceToConfirmHtml({}), /Nothing to confirm right now/);
});

test("the card stays hidden until the Google Cloud part is on, and a slow answer never replaces a newer one", async () => {
  const slot = { hidden: true, innerHTML: "" }, answers = [], opened = [];
  const refresh = createInsuranceToConfirm({ slot, load: () => new Promise((done, fail) => answers.push({ done, fail })), open: (id) => opened.push(id) });
  let run = refresh(); answers[0].done({ waiting: null }); await run; assert.equal(slot.hidden, true); assert.equal(slot.innerHTML, "");
  const older = refresh(), newer = refresh(); answers[2].done({ waiting: [] }); await newer; answers[1].done({ waiting: [row()] }); await older;
  assert.equal(slot.hidden, false); assert.match(slot.innerHTML, /Nothing to confirm/);
  run = refresh(); answers[3].fail(new Error("down")); await run; assert.match(slot.innerHTML, /isn't available right now/);
  slot.onclick({ target: { closest: () => ({ dataset: { insOpen: "BHW0999" } }) } }); assert.deepEqual(opened, ["BHW0999"]);
});

test("the route needs a signed-in person, and treats an earlier Cloud version as not on yet", async () => {
  const make = (session, reply) => { const exports = {}, calls = []; vm.runInNewContext(read("../netlify/functions/insurance-records.js"), { exports, require: (name) => name === "./_lib" ? { getSession: () => session, json: (statusCode, body) => ({ statusCode, ...body }) } : { cloudRequest: async (path) => { calls.push(path); return reply(); } } }); return { calls, call: () => exports.handler({ httpMethod: "POST", body: JSON.stringify({ action: "waiting" }) }) }; };
  const fail = (status) => () => { throw Object.assign(new Error("no"), { status }); };
  assert.equal((await make(null, () => ({})).call()).statusCode, 401);
  const good = make({ staffId: "s" }, () => ({ waiting: [row()], more: 0 })); const answer = await good.call();
  assert.equal(answer.waiting.length, 1); assert.deepEqual(good.calls, ["/v1/insurance-checks?waiting=1"]);
  for (const status of [400, 404]) assert.equal((await make({ staffId: "s" }, fail(status)).call()).waiting, null);
  assert.equal((await make({ staffId: "s" }, fail(500)).call()).statusCode, 502);
});
