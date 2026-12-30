// Made-up patients and made-up payer answers only.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
const { checkCoverage, saveable, MAX_CHECKS, pickSearchedPayer, identityCheck } = createRequire(import.meta.url)("../netlify/functions/lib/coverage-check.js");

const person = { id: "BHW0999", first: "Synthetic", last: "Patient", dob: "1950-01-02" };
const who = { name: { person: { firstName: "SYNTHETIC", lastName: "PATIENT" } }, dateOfBirth: "1950-01-02" };
const status = (value, extra = {}) => ({ status: value, service: { system: "STC", value: "30" }, ...extra });
const answer = (state, { plan = "", memberId = "", benefits = {}, extra = {} } = {}) => ({ errors: [], subscriber: { ...who, memberId }, plans: [{ name: plan, benefits: { statuses: [status(state, extra)], ...benefits } }] });
const advantage = (name) => ({ contactFollowingEntityForInformation: [{ service: { system: "STC", value: "30" }, messages: ["MA Bill Option Code - C"], relatedEntities: [{ type: "PRIMARY_PAYER", name: { organization: name } }] }] });
const partD = { contactFollowingEntityForInformation: [{ service: { system: "STC", value: "88" }, relatedEntities: [{ type: "PRIMARY_PAYER", name: { organization: "SYNTHETIC DRUG PLAN" } }] }] };
const failure = (code) => ({ errors: [{ code }], plans: [] });

async function run({ mbi = "", coverages = [], answers = {}, search = {}, onlyPayer }) {
  const calls = [], searches = [];
  const result = await checkCoverage({ patient: { ...person, mbi, coverages }, today: "2026-12-25", onlyPayer,
    searchPayer: async (name) => { searches.push(name); return search[name] || []; },
    send: async (request) => { calls.push(request); let a = answers[request.payerId]; if (typeof a === "function") a = a(request); return a instanceof Error ? Promise.reject(a) : a?.http ? { ok: false, status: a.http, data: {} } : { ok: true, status: 200, data: a || failure("75") }; } });
  return { result, calls, searches };
}

test("the missed-plan case: Medicare names the Advantage plan, and that plan is then checked and billed first", async () => {
  const { result, calls } = await run({ mbi: "1EG4TE5MK73",
    coverages: [{ payerName: "Medicare Part B of Maryland" }, { payerName: "Maryland Medicaid", memberId: "SYNMCD" }],
    answers: { CMS: answer("ACTIVE_COVERAGE", { plan: "Medicare", memberId: "1EG4TE5MK73", benefits: advantage("UNITEDHEALTHCARE") }), YSPCP: answer("ACTIVE_COVERAGE", { memberId: "SYNMCD" }), 87726: answer("ACTIVE_COVERAGE", { plan: "SYNTHETIC DUAL COMPLETE", memberId: "SYN123" }) } });
  assert.deepEqual(calls.map((c) => c.payerId), ["CMS", "YSPCP", "87726"]);
  assert.equal(calls[2].subscriber.memberId, undefined, "the Medicare number is not sent to the Advantage plan");
  assert.equal(result.state, "active");
  assert.equal(result.billFirst.memberId, "SYN123");
  assert.match(result.billFirst.plan, /DUAL COMPLETE/);
  assert.deepEqual(result.thenBill.map((x) => x.plan), ["Maryland Medicaid"]);
  assert.match(result.notes.join(" "), /not Original Medicare/);
  assert.match(result.notes.join(" "), /file lists Medicare Part B of Maryland first/);
  assert.doesNotMatch(JSON.stringify(result), /1EG4TE5MK73/);
});

test("when the Advantage plan can't confirm, staff still see its name and don't bill Original Medicare", async () => {
  const { result } = await run({ mbi: "1EG4TE5MK73", coverages: [{ payerName: "Medicare" }], answers: { CMS: answer("ACTIVE_COVERAGE", { benefits: advantage("SYNTHETIC LOCAL ADVANTAGE") }) } });
  assert.equal(result.state, "confirm");
  assert.equal(result.billFirst.plan, "SYNTHETIC LOCAL ADVANTAGE");
  assert.equal(result.billFirst.confirmed, false);
  assert.match(result.nextStep, /Original Medicare won't pay/);
});

test("Original Medicare alone is billed first, and a drug plan is never offered for a visit", async () => {
  const { result, calls } = await run({ mbi: "1EG4TE5MK73", coverages: [{ payerName: "Medicare" }], answers: { CMS: answer("ACTIVE_COVERAGE", { benefits: partD }) } });
  assert.equal(calls.length, 1);
  assert.equal(result.headline, "Active: Original Medicare");
  assert.equal(result.state, "active");
  assert.deepEqual(result.notes, []);
});

test("Medicaid goes last behind a commercial plan", async () => {
  const { result } = await run({ coverages: [{ payerName: "Medicaid", memberId: "M" }, { payerName: "Cigna", memberId: "C" }], answers: { YSPCP: answer("ACTIVE_COVERAGE"), HGJLR: answer("ACTIVE_COVERAGE", { plan: "Open Access" }) } });
  assert.match(result.billFirst.plan, /Cigna/);
  assert.deepEqual(result.thenBill.map((x) => x.plan), ["Maryland Medicaid"]);
});

test("a commercial plan plus Medicare is sent to billing instead of guessing the order", async () => {
  const { result } = await run({ mbi: "1EG4TE5MK73", coverages: [{ payerName: "Cigna", memberId: "C" }], answers: { CMS: answer("ACTIVE_COVERAGE"), HGJLR: answer("ACTIVE_COVERAGE") } });
  assert.equal(result.state, "confirm");
  assert.match(result.nextStep, /billing/);
});

test("ended plans are listed as not active, and the next step is discovery", async () => {
  const ended = answer("INACTIVE_COVERAGE", { plan: "Old Plan" });
  ended.subscriber.dates = { plan: { start: "2024-01-01", end: "2025-06-30" } };
  const { result } = await run({ coverages: [{ payerName: "Humana", memberId: "H" }], answers: { 61101: ended } });
  assert.equal(result.state, "none");
  assert.equal(result.needsDiscovery, true);
  assert.deepEqual(result.inactive.map((p) => [p.plan, p.ends]), [["Humana (Old Plan)", "2025-06-30"]]);
  assert.match(result.nextStep, /doesn't mean the patient is uninsured/);
});

test("a rejected member ID is retried once with name and birth date", async () => {
  const { result, calls } = await run({ coverages: [{ payerName: "Humana", memberId: "OLD" }], answers: { 61101: (req) => (req.subscriber.memberId ? failure("72") : answer("ACTIVE_COVERAGE", { memberId: "NEW" })) } });
  assert.equal(calls.length, 2);
  assert.equal(result.billFirst.memberId, "NEW");
});

test("an answer about a different person stops the check and shows none of that person's plan", async () => {
  const other = answer("ACTIVE_COVERAGE", { plan: "Someone Else's Plan", memberId: "OTHER1" });
  other.subscriber.dateOfBirth = "1988-08-08";
  const { result } = await run({ coverages: [{ payerName: "Humana", memberId: "OTHER1" }], answers: { 61101: other } });
  assert.equal(result.state, "mismatch");
  assert.equal(result.needsDiscovery, false);
  assert.doesNotMatch(JSON.stringify(result), /OTHER1|Someone Else/);
  assert.equal(identityCheck({ subscriber: { ...who, name: { person: { firstName: "SYNTHETIC", lastName: "MARRIED" } } } }, person), "review");
});

test("a payer that is down isn't an answer to keep; \"no such member\" is", async () => {
  for (const [code, kept] of [["42", false], ["41", false], ["75", true], ["72", true]]) {
    const result = await checkCoverage({ patient: { ...person, mbi: "", coverages: [{ payerName: "Humana", memberId: "H" }] }, dos: "", today: "2026-12-25", send: async () => ({ ok: true, status: 200, data: { errors: [{ code }] } }), searchPayer: async () => [] });
    assert.equal(!saveable(result), kept, code);
  }
});

test("Medicaid through a managed care plan: the plan is billed, not the state", async () => {
  const names = { contactFollowingEntityForInformation: [{ service: { system: "STC", value: "30" }, relatedEntities: [{ type: "MANAGED_CARE_ORGANIZATION", name: { organization: "MARYLAND PHYSICIANS CARE" } }] }] };
  const state = answer("ACTIVE_COVERAGE", { plan: "Medicaid", memberId: "SYNMCD", benefits: names }), coverages = [{ payerName: "Maryland Medicaid", memberId: "SYNMCD" }];
  const { result } = await run({ coverages, answers: { YSPCP: state, ZIJHE: answer("ACTIVE_COVERAGE", { plan: "HealthChoice", memberId: "SYNMPC" }) } });
  assert.equal(result.billFirst.payer, "Maryland Physicians Care"); assert.deepEqual(result.thenBill, []); assert.match(result.notes.join(" "), /Bill that plan, not Maryland Medicaid/);
  const alone = (await run({ coverages, answers: { YSPCP: state } })).result; assert.equal(alone.billFirst.payer, "Maryland Medicaid"); assert.doesNotMatch(alone.notes.join(" "), /Bill that plan/);
  const job = (await run({ coverages: [{ payerName: "Aetna", memberId: "SYN1" }, ...coverages], answers: { 60054: answer("ACTIVE_COVERAGE", { plan: "PPO", memberId: "SYN1" }), YSPCP: state, ZIJHE: answer("ACTIVE_COVERAGE", { memberId: "SYNMPC" }) } })).result;
  assert.equal(job.billFirst.payer, "Aetna"); assert.deepEqual(job.thenBill.map((x) => x.payer), ["Maryland Physicians Care"]);
});
