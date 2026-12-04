import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const careImport = require("../netlify/functions/care-log-import.js");
const scheduled = require("../netlify/functions/care-log-monthly.js")._test;
const careData = require("../netlify/functions/care-log-data.js")._test;

// Only the reserved synthetic patient is used here.
const PATIENT = Object.freeze({
  bhwPatientId: "BHW0000",
  name: "Synthetic Patient",
  selectable: true,
  programs: ["CCM"],
  icds: ["E11.9", "I10"],
  payer: "Synthetic Medicare",
  memberId: "SYNTHETIC-MBI",
});

// The synthetic patient's one cumulative intake record: entered once, Active.
const ACTIVE_CCM = Object.freeze({
  id: "enr-synthetic-ccm",
  bhwPatientId: "BHW0000",
  program: "CCM",
  status: "active",
  updatedAt: "2026-10-15T12:00:00Z",
  consent: { status: "current", date: "2026-10-15", reviewDue: "2027-10-15" },
  carePlan: { status: "active", shared: true },
  initiatingVisit: { status: "complete", date: "2026-10-15" },
});

// An in-memory stand-in for the RCM Cloud care-management log endpoints.
function fakeCloud(initialLogs = [], { enrollments = [ACTIVE_CCM] } = {}) {
  const logs = initialLogs.map((log) => ({ ...log }));
  const calls = [];
  let nextId = logs.length + 1;
  const cloudRequest = async (path, { method = "GET", body } = {}) => {
    calls.push({ path, method });
    if (path === "/v1/care-management/logs" && method === "GET") return { logs: logs.map((log) => ({ ...log })) };
    if (path === "/v1/care-management/logs" && method === "POST") {
      const log = { id: `log-${nextId++}`, ...body, updatedAt: "2026-11-01T11:00:00Z" };
      logs.push(log);
      return { log };
    }
    const match = path.match(/^\/v1\/care-management\/logs\/(.+)$/);
    if (match && method === "PUT") {
      const log = logs.find((item) => item.id === decodeURIComponent(match[1]));
      Object.assign(log, body, { updatedAt: "2026-11-20T15:00:00Z" });
      return { log };
    }
    if (path === "/v1/panel") return { profiles: [] };
    if (path.startsWith("/v1/care-program-enrollments")) return { enrollments: enrollments.map((item) => ({ ...item })) };
    throw new Error(`Unexpected request ${method} ${path}`);
  };
  return { logs, calls, deps: { cloudRequest, listCloudPatients: async () => [PATIENT] } };
}

const actor = careImport.SCHEDULED_ACTOR;

test("the practice month follows Eastern time, not UTC", () => {
  assert.equal(careImport.practiceMonth(new Date("2026-12-01T03:00:00Z")), "2026-11");
  assert.equal(careImport.practiceMonth(new Date("2026-12-01T11:00:00Z")), "2026-12");
});

test("preparing a month creates one Open monthly row per Active intake program, and re-running doesn't duplicate", async () => {
  const cloud = fakeCloud();
  const first = await careImport.prepareMonth({ actor, month: "2026-11", deps: cloud.deps });
  assert.equal(first.created, 1);
  assert.equal(cloud.logs.length, 1);
  const [row] = cloud.logs;
  assert.equal(row.bhwPatientId, "BHW0000");
  assert.equal(row.program, "CCM");
  assert.equal(row.type, "Monthly");
  assert.equal(row.serviceMonth, "2026-11-01");
  assert.equal(row.status, "Open");
  assert.equal(row.icd, "E11.9, I10");

  const again = await careImport.prepareMonth({ actor, month: "2026-11", deps: cloud.deps });
  assert.equal(again.created, 0);
  assert.equal(again.updated, 1);
  assert.equal(cloud.logs.length, 1);
});

test("a month with no rows in the month before still gets rows from the Active intake", async () => {
  const cloud = fakeCloud([{ id: "oct", bhwPatientId: "BHW0000", program: "CCM", type: "Monthly", serviceMonth: "2026-10-01", status: "Complete" }]);
  const summary = await careImport.prepareMonth({ actor, month: "2026-12", deps: cloud.deps });
  assert.equal(summary.created, 1);
  assert.equal(cloud.logs.filter((log) => log.serviceMonth === "2026-12-01").length, 1);
});

test("a patient on the Patient Registry without an Active intake gets no monthly row", async () => {
  const none = fakeCloud([], { enrollments: [] });
  const summary = await careImport.prepareMonth({ actor, month: "2026-11", deps: none.deps });
  assert.equal(summary.created, 0);
  assert.equal(summary.notEnrolled, 1);
  assert.equal(none.logs.length, 0);

  const potential = fakeCloud([], { enrollments: [{ ...ACTIVE_CCM, status: "potential" }] });
  const later = await careImport.prepareMonth({ actor, month: "2026-11", deps: potential.deps });
  assert.equal(later.created, 0);
  assert.equal(potential.logs.length, 0);
});

test("each month's row carries the intake's consent and care plan forward without re-entry", async () => {
  const cloud = fakeCloud();
  await careImport.prepareMonth({ actor, month: "2026-11", deps: cloud.deps });
  await careImport.prepareMonth({ actor, month: "2026-12", deps: cloud.deps });
  assert.equal(cloud.logs.length, 2);
  for (const row of cloud.logs) {
    const evidence = row.billingReadinessEvidence;
    assert.equal(evidence.carryForwardSource, "care-program-enrollment");
    assert.equal(evidence.consentStatus, "current");
    assert.equal(evidence.consentDate, "2026-10-15");
    assert.equal(evidence.carePlanStatus, "active");
    assert.equal(evidence.enrollmentRecordId, "enr-synthetic-ccm");
    // Monthly work still starts fresh each month.
    assert.equal(evidence.monthlyRequirementsMet, false);
    assert.equal(row.icd, "E11.9, I10");
  }
});

test("a saved entry stays saved when the month is prepared again by the schedule", async () => {
  const cloud = fakeCloud();
  await careImport.prepareMonth({ actor, month: "2026-11", deps: cloud.deps });
  const [row] = cloud.logs;
  // The same fields the log page's Save sends (action "care-log-save").
  await cloud.deps.cloudRequest(`/v1/care-management/logs/${row.id}`, {
    method: "PUT",
    body: { minutes: 25, activities: "Synthetic care coordination call", lastContact: "2026-11-18", status: "Complete" },
  });
  const putsBefore = cloud.calls.filter((call) => call.method === "PUT").length;
  const summary = await careImport.prepareMonth({ actor, month: "2026-11", onlyMissing: true, deps: cloud.deps });
  assert.equal(summary.created, 0);
  assert.equal(summary.skipped, 1);
  assert.equal(cloud.calls.filter((call) => call.method === "PUT").length, putsBefore);
  assert.equal(cloud.logs[0].minutes, 25);
  assert.equal(cloud.logs[0].activities, "Synthetic care coordination call");
  assert.equal(cloud.logs[0].status, "Complete");
});

test("a saved entry is what the log's billing readiness reads", async () => {
  const cloud = fakeCloud();
  await careImport.prepareMonth({ actor, month: "2026-11", deps: cloud.deps });
  const [prepared] = cloud.logs;
  assert.ok(careData.documentationGaps(prepared).includes("activity/documentation"));
  await cloud.deps.cloudRequest(`/v1/care-management/logs/${prepared.id}`, {
    method: "PUT",
    body: { minutes: 25, activities: "Synthetic care coordination call", lastContact: "2026-11-18" },
  });
  const { logs } = await cloud.deps.cloudRequest("/v1/care-management/logs");
  const saved = logs.find((log) => log.id === prepared.id);
  assert.equal(saved.minutes, 25);
  assert.ok(!careData.documentationGaps(saved).includes("activity/documentation"));
  const readiness = careData.billingReadiness({ ...saved, ctlNo: saved.bhwPatientId }, PATIENT);
  assert.ok(!readiness.blockers.includes("Patient Registry connection"));
});

test("the schedule only runs for the scheduler and only adds missing rows for the current Eastern month", async () => {
  const cloud = fakeCloud();
  const refused = await scheduled.handler({ body: "" }, {}, cloud.deps);
  assert.equal(refused.statusCode, 403);
  assert.equal(cloud.calls.length, 0);

  const deps = { ...cloud.deps, now: () => new Date("2026-12-01T11:00:00Z") };
  const ran = await scheduled.handler({ body: JSON.stringify({ next_run: "2026-12-02T11:00:00Z" }) }, {}, deps);
  assert.equal(ran.statusCode, 200);
  const result = JSON.parse(ran.body);
  assert.equal(result.month, "2026-12");
  assert.equal(result.summary.created, 1);

  const retry = JSON.parse((await scheduled.handler({ body: JSON.stringify({ next_run: "2026-12-03T11:00:00Z" }) }, {}, deps)).body);
  assert.equal(retry.summary.created, 0);
  assert.equal(retry.summary.skipped, 1);
  assert.equal(cloud.logs.length, 1);
});

test("netlify.toml schedules the monthly preparation early on the 1st to 3rd", async () => {
  const { readFile } = await import("node:fs/promises");
  const toml = await readFile(new URL("../netlify.toml", import.meta.url), "utf8");
  assert.match(toml, /\[functions\."care-log-monthly"\]\s+schedule = "0 11 1-3 \* \*"/);
});
