// Made-up people and mocked services only: no Stedi or registry call leaves here.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
const require = createRequire(import.meta.url), env = { SESSION_SECRET: "synthetic", CREWHQ_CLOUD_TOKEN_SECRET: "synthetic", RCM_CLOUD_API_URL: "https://rcm.test", STEDI_KEY_PREFIX: "a", STEDI_KEY_SUFFIX: "b" };
Object.assign(process.env, env);
const { startSearch, lookAtSearch, searchView, chosenPlans, readAnswer, searchRequest } = require("../netlify/functions/lib/insurance-discovery.js");
const ID = "TMP-20261229-0001", person = { bhwPatientId: ID, legalFirstName: "Madeup Ann", legalLastName: "Rivera", dateOfBirth: "1956-02-03", patientStatus: "prospective" };
const context = { bhwPatientId: ID, first: "Madeup Ann", last: "Rivera", dob: "1956-02-03", dos: "2026-12-29", providerNpi: "1306511597" };
const item = (payer, memberId, more = {}) => ({ payer: { name: payer }, subscriber: { firstName: "MADEUP", lastName: "RIVERA", dateOfBirth: "19560203", memberId, ...more.person }, planDateInformation: { planBegin: "20260101", ...more.dates }, benefitsInformation: more.benefits || [{ code: "1", serviceTypeCodes: ["30"] }] });

async function world({ patient = person, stedi = () => ({ status: "COMPLETE", discoveryId: "d1", coveragesFound: 1, items: [item("AETNA", "A1")] }), job = null } = {}, work) {
  const real = globalThis.fetch, seen = { stedi: [], job };
  globalThis.fetch = async (url, options = {}) => {
    const body = options.body && JSON.parse(options.body);
    if (String(url).includes("stedi.com")) { seen.stedi.push({ url: String(url), body }); const answer = stedi(body, url); if (answer instanceof Error) throw answer; return Response.json(answer, { status: answer.http || 200 }); }
    if (String(url).endsWith("/v1/patients")) return Response.json({ patients: [patient] });
    if (body.action === "read") return Response.json({ job: seen.job });
    if (body.action === "begin") { if (seen.job && !(body.newSearch && ["COMPLETE", "ERROR"].includes(seen.job.status))) return Response.json({ acquired: false, job: seen.job }); seen.job = { runId: "r1", context: body.context, status: "STARTING", startedAt: new Date().toISOString(), results: [] }; return Response.json({ acquired: true, job: seen.job }); }
    seen.job = { ...seen.job, status: body.status, discoveryId: body.discoveryId || seen.job.discoveryId, results: body.results, error: body.error || "", updatedAt: new Date().toISOString() }; return Response.json({ job: seen.job });
  };
  try { await work(seen); } finally { globalThis.fetch = real; }
}
const start = (more) => startSearch({ patientId: ID, state: "md", ...more }, { staffId: "s1" }, "Key x");

test("only a new person is searched, with their state and never a Social Security number", async () => {
  await world({}, async (seen) => {
    await assert.rejects(startSearch({ patientId: "BHW0999", state: "MD" }, {}, "Key x"), { status: 400 }); await assert.rejects(start({ state: "" }), /state the patient lives in/); assert.equal(seen.stedi.length, 0);
    const job = await start(); assert.equal(job.status, "COMPLETE"); assert.equal(seen.stedi.length, 1); assert.deepEqual(seen.stedi[0].body.subscriber, { firstName: "Madeup Ann", lastName: "Rivera", dateOfBirth: "19560203", address: { state: "MD" } });
    await start(); assert.equal(seen.stedi.length, 1, "a second press the same day is the same search"); await start({ again: true }); assert.equal(seen.stedi.length, 2);
  });
  await world({ patient: { ...person, patientStatus: "converted" } }, async (seen) => { await assert.rejects(start(), { status: 409 }); assert.equal(seen.stedi.length, 0); });
  const moved = searchRequest({ patient: { state: "PA", address1: "1 Old Rd", city: "York", postalCode: "17401" }, context }, "MD"); assert.deepEqual(moved.subscriber.address, { state: "MD" }, "an address in another state stays out");
});

test("a search whose answer was lost is never started again by itself", async () => {
  await world({ stedi: () => new Error("reset") }, async (seen) => {
    assert.equal((await start()).status, "UNCERTAIN"); await start(); await start({ again: true }); assert.equal(seen.stedi.length, 1);
    const { job } = await lookAtSearch({ patientId: ID }, {}, "Key x"); assert.equal(searchView(job).status, "unsure"); assert.equal(seen.stedi.length, 1);
  });
  await world({ stedi: () => ({ http: 403 }) }, async () => { const job = await start(); assert.equal(searchView(job).status, "failed"); });
});

test("a slow search is read later from the same reference", async () => {
  await world({ stedi: (body) => body ? { http: 202, status: "PENDING", discoveryId: "d9", items: [] } : { status: "COMPLETE", discoveryId: "d9", coveragesFound: 1, items: [item("AETNA", "A1")] } }, async (seen) => {
    assert.equal(searchView(await start()).status, "searching"); const { job } = await lookAtSearch({ patientId: ID }, {}, "Key x"); assert.match(seen.stedi[1].url, /\/d9$/); assert.equal(seen.stedi[1].body, undefined); assert.equal(searchView(job).status, "done");
  });
  assert.equal(searchView({ status: "STARTING", startedAt: new Date(Date.now() - 200000).toISOString() }).status, "unsure"); assert.equal(searchView(null).status, "none");
});

test("ended plans, plans on file and other people's plans are told apart", () => {
  const answer = readAnswer({ status: "COMPLETE", coveragesFound: 6, items: [item("AETNA", "A1"), item("MARYLAND MEDICAID", "M2", { dates: { planEnd: "20260301" } }), item("CIGNA", "C3", { benefits: [{ code: "6", serviceTypeCodes: ["30"] }] }),
    item("HUMANA", "SECRET", { person: { firstName: "OTHER", lastName: "PERSON", dateOfBirth: "19700101" } }), item("UNITEDHEALTHCARE", "U5", { person: { lastName: "RIVERS" } }), item("SAME NAME PLAN", "SECRET2", { person: { dateOfBirth: "19880101" } })] }, context);
  assert.doesNotMatch(JSON.stringify(answer), /SECRET|OTHER|19700101|19880101/);
  const view = searchView({ status: "COMPLETE", context, ...answer }, { onFile: [{ payerName: "Aetna", memberId: "A1" }] }); assert.equal(view.others, 2);
  assert.deepEqual(view.plans.map((p) => [p.payer, p.state, p.person, p.onFile]), [["AETNA", "active", "match", true], ["MARYLAND MEDICAID", "inactive", "match", false], ["CIGNA", "inactive", "match", false], ["UNITEDHEALTHCARE", "active", "review", false]]);
  for (const bad of [{ status: "ERROR", items: [] }, { status: "COMPLETE" }, { status: "COMPLETE", coveragesFound: 2, items: [] }]) assert.throws(() => readAnswer(bad, context));
});

test("ticked plans go to the insurance check; a Medicare number goes as the Medicare number", async () => {
  await world({ stedi: () => ({ status: "COMPLETE", discoveryId: "d1", coveragesFound: 2, items: [item("MEDICARE", "1EG4TE5MK73"), item("MARYLAND MEDICAID", "M2")] }) }, async () => {
    await start(); const chosen = await chosenPlans({ patientId: ID }, {}, [0, 1]); assert.equal(chosen.mbi, "1EG4TE5MK73");
    assert.deepEqual(chosen.coverages.map((c) => [c.payerName, c.memberId]), [["MEDICARE", ""], ["MARYLAND MEDICAID", "M2"]]); await assert.rejects(chosenPlans({ patientId: ID }, {}, [7]), { status: 409 });
  });
});
