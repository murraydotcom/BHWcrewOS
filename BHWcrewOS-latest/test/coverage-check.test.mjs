// Made-up patients and made-up payer answers only.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
const { checkCoverage, MAX_CHECKS, pickSearchedPayer, identityCheck } = createRequire(import.meta.url)("../netlify/functions/lib/coverage-check.js");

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
  assert.deepEqual(result.inactive, [{ plan: "Humana (Old Plan)", ends: "2025-06-30" }]);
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

test("a payer that is down, or a missing Medicare number, is 'not confirmed', not 'no coverage'", async () => {
  const down = await run({ coverages: [{ payerName: "Humana", memberId: "H" }], answers: { 61101: new Error("timeout") } });
  assert.equal(down.result.state, "unknown");
  const noMbi = await run({ coverages: [{ payerName: "Medicare" }] });
  assert.equal(noMbi.calls.length, 0);
  assert.match(noMbi.result.problems[0].reason, /No Medicare number on file/);
});

test("an unclear plan name is not guessed, and a clear one uses Stedi's directory", async () => {
  assert.equal(pickSearchedPayer("Synthetic Mutual", [{ id: "WRONG", name: "Blue Cross of Somewhere" }]), null);
  const found = await run({ coverages: [{ payerName: "Synthetic Mutual", memberId: "S" }], search: { "Synthetic Mutual": [{ id: "SYNMU", name: "Synthetic Mutual Insurance Company" }] }, answers: { SYNMU: answer("ACTIVE_COVERAGE") } });
  assert.deepEqual(found.calls.map((c) => c.payerId), ["SYNMU"]);
  const unclear = await run({ coverages: [{ payerName: "Mystery Plan X" }] });
  assert.equal(unclear.calls.length, 0);
  assert.match(unclear.result.problems[0].reason, /no clear match/);
});

test("one press stays inside the paid-check limit", async () => {
  const { result, calls } = await run({ mbi: "1EG4TE5MK73", coverages: ["Humana", "Aetna", "Cigna", "Kaiser"].map((payerName) => ({ payerName, memberId: "X" })), answers: { CMS: answer("ACTIVE_COVERAGE", { benefits: advantage("UNITEDHEALTHCARE") }) } });
  assert.ok(calls.length <= MAX_CHECKS);
  assert.equal(result.checksUsed, calls.length);
});

test("a follow-up asks only the plan that discovery named", async () => {
  const { calls } = await run({ mbi: "1EG4TE5MK73", coverages: [{ payerName: "Humana" }], onlyPayer: "UnitedHealthcare", answers: { 87726: answer("ACTIVE_COVERAGE") } });
  assert.deepEqual(calls.map((c) => c.payerId), ["87726"]);
});
