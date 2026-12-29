import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { EventEmitter } from "node:events";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const libPath = require.resolve("../netlify/functions/_lib.js");
const cloudPath = require.resolve("../netlify/functions/lib/cloud-patients.js");
const actionPath = require.resolve("../netlify/functions/action.js");
const testPatient = { bhwPatientId: "BHW0000", name: "Synthetic Test Patient", dob: "1950-01-02" };

function loadAction({ visits = [], respond = null } = {}) {
  const cloudWrites = [];
  require.cache[libPath] = {
    id: libPath, filename: libPath, loaded: true,
    exports: {
      DB: {}, DIVISIONS: [], normalizeDivision: (value) => value,
      httpJson: async () => ({ ok: true, status: 200, data: {} }),
      queryDb: async () => [], createPage: async () => ({ id: "unused" }), updatePage: async () => ({}),
      P: { title: () => "", date: () => "", text: () => "" },
      W: { text: (v) => v, title: (v) => v, date: (v) => v, sel: (v) => v, rel: (v) => v },
      getSession: () => ({ staffId: "staff-synthetic", name: "Synthetic Clinician", scope: "clinical", authTime: Date.now() }),
      visibleDivisions: () => ["Care Management", "Primary Care"],
      json: (statusCode, body) => ({ statusCode, body: JSON.stringify(body) }),
    },
  };
  require.cache[cloudPath] = {
    id: cloudPath, filename: cloudPath, loaded: true,
    exports: {
      listCloudPatients: async () => [testPatient],
      parsePatientName: () => ({}),
      cloudRequest: async (path, options = {}) => {
        cloudWrites.push({ path, method: options.method || "GET", body: options.body });
        const custom = respond && respond(path, options);
        if (custom) return custom;
        if (path.startsWith("/v1/wellness-visits") && !options.method) return { visits };
        return { visit: { id: "visit-new", updatedAt: "2026-12-12T00:00:00Z" } };
      },
    },
  };
  delete require.cache[actionPath];
  return { handler: require(actionPath).handler, cloudWrites };
}

async function run(handler, body) {
  const response = await handler({ httpMethod: "POST", body: JSON.stringify(body) });
  return { status: response.statusCode, body: JSON.parse(response.body) };
}

test("starting an AWV while one is in progress returns the open one instead of a duplicate", async () => {
  const open = { id: "visit-open", bhwPatientId: "BHW0000", status: "In Progress", steps: ["In Progress"] };
  const { handler, cloudWrites } = loadAction({ visits: [open] });
  const response = await run(handler, { action: "awv-save", patientId: "BHW0000", step: 1, stepStatus: "In Progress", answers: {} });
  assert.equal(response.status, 409);
  assert.equal(response.body.existingId, "visit-open");
  assert.equal(cloudWrites.some((c) => c.method === "POST"), false);
});

test("a completed AWV does not block starting next year's", async () => {
  const done = { id: "visit-done", bhwPatientId: "BHW0000", status: "Completed", steps: Array(5).fill("Complete") };
  const { handler, cloudWrites } = loadAction({ visits: [done] });
  const response = await run(handler, { action: "awv-save", patientId: "BHW0000", step: 1, stepStatus: "In Progress", answers: {} });
  assert.equal(response.status, 200);
  assert.equal(cloudWrites.at(-1).path, "/v1/patients/BHW0000/wellness-visits");
});

test("an AWV cannot be marked Completed until the Health Risk Assessment step is complete", async () => {
  const visit = { id: "visit-1", bhwPatientId: "BHW0000", status: "In Progress", steps: ["In Progress", "Complete", "Complete", "Complete", "Complete"], answers: [{}, {}, {}, {}, {}] };
  const { handler, cloudWrites } = loadAction({ visits: [visit] });
  const blocked = await run(handler, { action: "awv-save", id: "visit-1", status: "Completed" });
  assert.equal(blocked.status, 400);
  assert.match(blocked.body.error, /Health Risk Assessment/);
  assert.equal(cloudWrites.some((c) => c.method === "PUT"), false);

  visit.steps[0] = "Complete";
  const ok = await run(handler, { action: "awv-save", id: "visit-1", status: "Completed" });
  assert.equal(ok.status, 200);
  const put = cloudWrites.find((c) => c.method === "PUT");
  assert.equal(put.body.status, "Completed");
  assert.equal(put.body.review, "Pending Review");
});

// ---- Stedi AWV status: calendar rule and G0402 kept apart ----
async function stediCheck(benefitDescription) {
  const source = await readFile(new URL("../netlify/functions/stedi.js", import.meta.url), "utf8");
  const cloudCalls = [];
  const response = { errors: [], plans: [{ benefits: {
    statuses: [{ coverageLevel: "INDIVIDUAL", status: "ACTIVE_COVERAGE", service: { system: "STC", value: "30" } }],
    benefitDescription,
  } }] };
  const https = { request(options, callback) {
    const req = { on() { return req; }, setTimeout() { return req; }, destroy() {}, write() {},
      end() { const res = new EventEmitter(); res.statusCode = 200; callback(res); res.emit("data", JSON.stringify(response)); res.emit("end"); } };
    return req;
  } };
  const exports = {};
  vm.runInNewContext(source, {
    Buffer, exports, process: { env: { STEDI_KEY_PREFIX: "synthetic-", STEDI_KEY_SUFFIX: "key" } },
    require(id) {
      if (id === "https") return https;
      if (id === "./_lib") return { getSession: () => ({ staffId: "synthetic-test" }), json: (code, body) => ({ statusCode: code, body: JSON.stringify(body) }) };
      if (id === "./lib/cloud-patients") return {
        cloudRequest: async (path, options) => { cloudCalls.push({ path, body: options.body }); return path.startsWith("/v1/care-program-enrollments") ? { enrollments: [] } : { profile: { id: "p" } }; },
        listCloudPatients: async () => [{ bhwPatientId: "BHWTEST1", legalFirstName: "Synthetic", legalLastName: "Medicare", dateOfBirth: "1950-01-02", medicareMbi: "1EG4TE5MK73", primaryPayer: "Medicare", patientStatus: "Active" }],
        normalizeMedicareMbi: (v) => v, isValidMedicareMbi: () => true, resolveMedicareMbi: (p) => p.medicareMbi,
      };
      if (id === "./lib/coverage-check") return require("../netlify/functions/lib/coverage-check.js");
      if (id === "./lib/medicare-wellness") return require("../netlify/functions/lib/medicare-wellness.js");
      if (id === "./lib/hets-preventive") return require("../netlify/functions/lib/hets-preventive.js");
      if (id === "./lib/insurance-check-save") return {};
      throw new Error(`Unexpected require: ${id}`);
    },
  });
  await exports.handler({ httpMethod: "POST", headers: { "x-nf-client-connection-ip": "192.0.2.44" }, body: JSON.stringify({ action: "check", patientId: "BHWTEST1" }) });
  return cloudCalls.find((c) => c.body && "awvStatus" in c.body).body;
}

const visitOn = (code, date) => ({ coverageLevel: "INDIVIDUAL", service: { system: "HCPCS", value: code }, dates: { latestVisit: { start: date } } });
const iso = (d) => d.toISOString().slice(0, 10);

test("an IPPE (G0402) date alone is not treated as an annual wellness visit", async () => {
  const tracker = await stediCheck([visitOn("G0402", iso(new Date(Date.now() - 400 * 86400000)))]);
  assert.equal(tracker.awvLastDate || "", "");
  assert.notEqual(tracker.awvStatus, "Due now");
});

test("the next AWV is due from the 1st of the same month a year after the last one", async () => {
  const now = new Date();
  // Last AWV in this month last year, late in the month: due now (1st of this month has passed or is today).
  const lastYear = `${now.getUTCFullYear() - 1}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-28`;
  const due = await stediCheck([visitOn("G0439", lastYear)]);
  assert.equal(due.awvStatus, "Due now");
  assert.equal(due.awvNextEligibleDate, `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`);

  // Last AWV ten months ago: not yet payable, shows as Upcoming.
  const tenMonths = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 10, 5));
  const upcoming = await stediCheck([visitOn("G0439", iso(tenMonths))]);
  assert.equal(upcoming.awvStatus, "Upcoming");

  // Last AWV two months ago: recently done.
  const twoMonths = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 5));
  const recent = await stediCheck([visitOn("G0439", iso(twoMonths))]);
  assert.equal(recent.awvStatus, "Recently done");
});

// ---- Patient-completed HRA: send through the portal, pull answers into step 1 ----
function loadActionWith({ visits, responses = [] }) {
  return loadAction({
    visits,
    respond: (path) => {
      if (path.startsWith("/v1/questionnaire-responses")) return { responses };
      if (path.includes("/charmed/screening-invitations")) return { eventId: "evt-synthetic", destination: "s***@example.test" };
      return null;
    },
  });
}

test("Send HRA builds a Primary Care portal task bound to the AWV visit", async () => {
  const visit = { id: "visit-open", bhwPatientId: "BHW0000", status: "In Progress", steps: [] };
  const { handler, cloudWrites } = loadActionWith({ visits: [visit] });
  const response = await run(handler, { action: "awv-hra-send", id: "visit-open" });
  assert.equal(response.status, 200);
  const send = cloudWrites.find((c) => c.path.includes("screening-invitations"));
  assert.equal(send.path, "/v1/patients/BHW0000/charmed/screening-invitations");
  assert.deepEqual(send.body, {
    assessmentId: "visit-open", kind: "awv", audience: "self",
    screenings: ["Annual Wellness Visit — Health Risk Assessment"], staffApprovalAttestation: true,
  });
});

test("Send HRA refuses a finished AWV", async () => {
  const visit = { id: "visit-done", bhwPatientId: "BHW0000", status: "Completed", steps: [] };
  const { handler, cloudWrites } = loadActionWith({ visits: [visit] });
  const response = await run(handler, { action: "awv-hra-send", id: "visit-done" });
  assert.equal(response.status, 409);
  assert.equal(cloudWrites.some((c) => c.path.includes("screening-invitations")), false);
});

test("Pull answers returns the newest HRA response for this AWV only", async () => {
  const visit = { id: "visit-open", bhwPatientId: "BHW0000", status: "In Progress", steps: [] };
  const responses = [
    { assessmentId: "visit-open", screeningId: "awv-hra", submittedAt: "2026-12-10T10:00:00Z", answers: { fell: "Yes" } },
    { assessmentId: "visit-open", screeningId: "awv-hra", submittedAt: "2026-12-11T10:00:00Z", answers: { fell: "No" } },
    { assessmentId: "visit-other", screeningId: "awv-hra", submittedAt: "2026-12-12T10:00:00Z", answers: { fell: "Yes" } },
  ];
  const { handler } = loadActionWith({ visits: [visit], responses });
  const response = await run(handler, { action: "awv-hra-answers", id: "visit-open" });
  assert.equal(response.status, 200);
  assert.equal(response.body.found, true);
  assert.deepEqual(response.body.answers, { fell: "No" });
  const none = await run(loadActionWith({ visits: [visit], responses: [] }).handler, { action: "awv-hra-answers", id: "visit-open" });
  assert.equal(none.body.found, false);
});

test("each patient HRA answer maps to a valid wizard answer, and staff entries are kept", async () => {
  const form = await readFile(new URL("../bhw-questionnaire.html", import.meta.url), "utf8");
  const formScript = form.slice(form.indexOf("const YNA ="), form.indexOf("const QUESTIONNAIRES ="))
    + form.slice(form.indexOf("const QUESTIONNAIRES ="), form.indexOf("\n};", form.indexOf("const QUESTIONNAIRES =")) + 3)
    + "\nglobalThis.__hra = QUESTIONNAIRES['awv-hra'];";
  const formCtx = {}; vm.createContext(formCtx); vm.runInContext(formScript, formCtx);
  const questions = formCtx.__hra.questions.filter((q) => q.id);

  const page = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const pageScript = page.slice(page.indexOf("const YN ="), page.indexOf("function awvCard"))
    + page.slice(page.indexOf("const HRA_OPTION_LISTS"), page.indexOf("function printClockSheet"))
    + "\nglobalThis.__flow = AWV_FLOW; globalThis.__map = hraMapAnswers; globalThis.__apply = awvApplyHra; globalThis.__setAwv = (v) => { AWV = v; };";
  const ctx = { AWV: null }; vm.createContext(ctx); vm.runInContext("var AWV = null;\n" + pageScript.replace(/\blet AWV\b[^;]*;/, ""), ctx);
  const items = Object.fromEntries(ctx.__flow[0].items.filter((it) => it.k).map((it) => [it.k, it]));

  for (const pickIndex of [0, 1, 2]) {
    const answers = {};
    for (const q of questions) {
      if (q.type === "long") answers[q.id] = `synthetic ${q.id}`;
      else if (q.type === "single") answers[q.id] = q.options[Math.min(pickIndex, q.options.length - 1)];
      else if (q.type === "multi") answers[q.id] = q.options.slice(pickIndex, pickIndex + 2);
    }
    const mapped = ctx.__map(answers);
    for (const [key, value] of Object.entries(mapped)) {
      const item = items[key];
      assert.ok(item, `unknown wizard field ${key}`);
      if (item.t === "radio") assert.ok(item.o.includes(value), `${key}: ${value}`);
      if (item.t === "multi") for (const v of value) assert.ok(item.o.includes(v), `${key}: ${v}`);
    }
    // Every patient question lands somewhere in step 1.
    const covered = new Set(["sleepApnea", "meds", "allergies", "other"]);
    for (const q of questions) {
      const src = page.slice(page.indexOf("const HRA_TEXT"), page.indexOf("function hraMapAnswers"));
      assert.ok(covered.has(q.id) || new RegExp(`\\b${q.id}:`).test(src), `patient question ${q.id} is not mapped`);
    }
  }

  ctx.__setAwv({ answers: [{ fell: "Yes", cur: "staff entry" }, {}, {}, {}, {}] });
  const filled = vm.runInContext("__apply({ fell: 'No', currentConditions: 'patient entry', seatbelt: 'Yes' })", ctx);
  assert.equal(filled, 1);
  const kept = vm.runInContext("AWV.answers[0]", ctx);
  assert.equal(kept.fell, "Yes");
  assert.equal(kept.cur, "staff entry");
  assert.equal(kept.seatbelt, "Yes");
});
