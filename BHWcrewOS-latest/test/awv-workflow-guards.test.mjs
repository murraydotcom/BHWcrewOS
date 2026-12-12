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

function loadAction({ visits = [] } = {}) {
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
      if (id === "./lib/hets-preventive") return require("../netlify/functions/lib/hets-preventive.js");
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
