import crypto from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { createOperationsApp } from "../cloud/operations-api/app.mjs";
import {
  checkinOutreachConfig,
  checkinWeekKey,
  createCheckinOutreachService,
  eligibleCheckinPatients,
  localWeekday,
  weeklyCheckinCommunicationId,
} from "../cloud/operations-api/checkin-outreach.mjs";

// Synthetic patient BHW0000 only. BHW9999 is a made-up placeholder used to
// prove that non-synthetic patients are never texted in synthetic-only mode.
const MONDAY_10AM_ET = new Date("2026-11-30T15:00:00.000Z");
const SUNDAY_10AM_ET = new Date("2026-11-29T15:00:00.000Z");
const WEDNESDAY_10AM_ET = new Date("2026-12-02T15:00:00.000Z");
const MONDAY_11PM_ET = new Date("2026-12-01T04:00:00.000Z");
const ENABLED = {
  PATIENT_CHECKIN_OUTREACH_ENABLED: "true",
  PATIENT_CHECKIN_URL: "https://mybhw.example/bhw-checkin.html?program=primary&return=portal",
};

function fakeRepository({ enrollments = [], contexts = {} } = {}) {
  const communications = new Map();
  const audits = [];
  return {
    communications,
    audits,
    async listActiveCareProgramEnrollments(programs) {
      return enrollments.filter((item) => programs.includes(item.program));
    },
    async reserveCommunication(communication) {
      if (communications.has(communication.id)) return { created: false, communication: communications.get(communication.id) };
      communications.set(communication.id, { ...communication });
      return { created: true, communication: { ...communication } };
    },
    async getCommunication(id) { return communications.get(id) || null; },
    async updateCommunication(id, patch) {
      communications.set(id, { ...communications.get(id), ...patch });
      return communications.get(id);
    },
    async getPatientMessagingContext(id) { return contexts[id] || null; },
    async recordWorkflowAudit(event) { audits.push(event); },
  };
}

const allow = async () => true;

test("weekly check-in config is off and synthetic-only by default", () => {
  const config = checkinOutreachConfig({});
  assert.equal(config.enabled, false);
  assert.equal(config.syntheticOnly, true);
  assert.deepEqual(config.programs, ["RPM", "CCM"]);
  assert.equal(config.sendDay, 1);
  assert.equal(config.checkinUrl, "");
  assert.equal(checkinOutreachConfig({ PATIENT_CHECKIN_URL: "http://insecure.example" }).checkinUrl, "");
  assert.deepEqual(checkinOutreachConfig({ PATIENT_CHECKIN_OUTREACH_PROGRAMS: "rpm, bogus, RTM" }).programs, ["RPM", "RTM"]);
});

test("week keys and weekdays use the practice time zone", () => {
  assert.equal(localWeekday(MONDAY_10AM_ET), 1);
  assert.equal(checkinWeekKey(MONDAY_10AM_ET), "2026-W49");
  assert.equal(checkinWeekKey(SUNDAY_10AM_ET), "2026-W48");
  assert.equal(checkinWeekKey(WEDNESDAY_10AM_ET), "2026-W49");
  // 11 PM Monday in New York is already Tuesday in UTC; still the same week.
  assert.equal(checkinWeekKey(MONDAY_11PM_ET), "2026-W49");
});

test("a patient in both RPM and CCM is counted once and inactive enrollments are ignored", () => {
  const patients = eligibleCheckinPatients([
    { bhwPatientId: "BHW0000", program: "RPM", status: "active" },
    { bhwPatientId: "BHW0000", program: "CCM", status: "active" },
    { bhwPatientId: "BHW0000", program: "PCM", status: "active" },
    { bhwPatientId: "BHW9999", program: "RPM", status: "paused" },
    { bhwPatientId: "not-an-id", program: "RPM", status: "active" },
  ], ["RPM", "CCM"]);
  assert.deepEqual(patients, [{ bhwPatientId: "BHW0000", programs: ["CCM", "RPM"] }]);
});

test("synthetic run records a BHW0000 preview once a week and never calls Dialpad", async () => {
  const sent = [];
  const dialpad = { configured: true, async sendSms(input) { sent.push(input); return { providerMessageId: "x" }; } };
  const repository = fakeRepository({ enrollments: [
    { bhwPatientId: "BHW0000", program: "RPM", status: "active" },
    { bhwPatientId: "BHW9999", program: "CCM", status: "active" },
  ] });
  let now = MONDAY_10AM_ET;
  const service = createCheckinOutreachService(repository, { environment: ENABLED, dialpad, clock: () => now, verifyDispatcher: allow });

  const first = await service.run("Bearer scheduler");
  assert.equal(first.week, "2026-W49");
  assert.deepEqual(first.results.map(({ bhwPatientId, status, reason }) => [bhwPatientId, status, reason]), [
    ["BHW0000", "preview", "synthetic-preview"],
    ["BHW9999", "skipped", "synthetic-only"],
  ]);
  assert.equal(sent.length, 0);
  const record = repository.communications.get(weeklyCheckinCommunicationId("BHW0000", "2026-W49"));
  assert.equal(record.status, "not-sent");
  assert.equal(record.statusReason, "synthetic-preview");
  assert.equal(record.containsPhi, false);
  assert.match(record.content, /weekly check-in/);
  assert.match(record.content, /https:\/\/mybhw\.example\/bhw-checkin\.html/);
  assert.match(record.content, /Reply STOP to opt out/);

  now = WEDNESDAY_10AM_ET;
  const again = await service.run("Bearer scheduler");
  assert.equal(again.results[0].status, "already-sent-this-week");
  assert.equal(repository.communications.size, 1);

  const status = await service.status();
  assert.equal(status.week, "2026-W49");
  assert.deepEqual(status.patients.map((row) => [row.bhwPatientId, row.reminder?.status]), [["BHW0000", "not-sent"]]);
});

test("runs do nothing when off, before the send day or in quiet hours", async () => {
  const repository = fakeRepository({ enrollments: [{ bhwPatientId: "BHW0000", program: "RPM", status: "active" }] });
  const off = createCheckinOutreachService(repository, { environment: {}, clock: () => MONDAY_10AM_ET, verifyDispatcher: allow });
  assert.equal((await off.run("x")).reason, "outreach-not-enabled");
  const wednesday = createCheckinOutreachService(repository, {
    environment: { ...ENABLED, PATIENT_CHECKIN_OUTREACH_DAY: "4" }, clock: () => WEDNESDAY_10AM_ET, verifyDispatcher: allow,
  });
  assert.equal((await wednesday.run("x")).reason, "before-send-day");
  const night = createCheckinOutreachService(repository, { environment: ENABLED, clock: () => MONDAY_11PM_ET, verifyDispatcher: allow });
  assert.equal((await night.run("x")).reason, "quiet-hours");
  assert.equal(repository.communications.size, 0);
});

test("a run needs the scheduler's credentials", async () => {
  const service = createCheckinOutreachService(fakeRepository(), {
    environment: ENABLED, clock: () => MONDAY_10AM_ET,
    verifyDispatcher: async () => { throw Object.assign(new Error("dispatcher is not authorized"), { status: 401 }); },
  });
  await assert.rejects(service.run(""), { status: 401 });
  const unwired = createCheckinOutreachService(fakeRepository(), { environment: ENABLED, clock: () => MONDAY_10AM_ET });
  await assert.rejects(unwired.run("x"), { status: 503 });
});

test("live mode texts only consented, active, reachable patients (placeholder data)", async () => {
  const sent = [];
  const dialpad = { configured: true, async sendSms(input) { sent.push(input); return { providerMessageId: "dp-1", providerStatus: "queued" }; } };
  const consent = (id) => ({ bhwPatientId: id, channel: "sms", status: "current", verifiedAt: "2026-11-01T00:00:00.000Z", evidenceReference: "synthetic" });
  const repository = fakeRepository({
    enrollments: ["BHW9991", "BHW9992", "BHW9993", "BHW9994"].map((bhwPatientId) => ({ bhwPatientId, program: "RPM", status: "active" })),
    contexts: {
      BHW9991: { patient: { patientStatus: "active" }, contact: { phoneE164: "+15555550101" }, smsConsent: consent("BHW9991") },
      BHW9992: { patient: { patientStatus: "active" }, contact: { phoneE164: "+15555550102" }, smsConsent: null },
      BHW9993: { patient: { patientStatus: "active" }, contact: { phoneE164: "+15555550103" }, smsConsent: consent("BHW9993"), smsSuppression: { active: true } },
      BHW9994: { patient: { patientStatus: "inactive" }, contact: { phoneE164: "+15555550104" }, smsConsent: consent("BHW9994") },
    },
  });
  const service = createCheckinOutreachService(repository, {
    environment: { ...ENABLED, PATIENT_CHECKIN_OUTREACH_SYNTHETIC_ONLY: "false" },
    dialpad, clock: () => MONDAY_10AM_ET, verifyDispatcher: allow,
  });
  const result = await service.run("x");
  assert.deepEqual(result.results.map(({ bhwPatientId, status, reason }) => [bhwPatientId, status, reason || ""]), [
    ["BHW9991", "sent", ""],
    ["BHW9992", "suppressed", "sms-consent-not-found"],
    ["BHW9993", "suppressed", "sms-opted-out"],
    ["BHW9994", "suppressed", "patient-not-active"],
  ]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "+15555550101");
  assert.equal(sent[0].idempotencyKey, weeklyCheckinCommunicationId("BHW9991", "2026-W49"));
  assert.equal((await service.run("x")).results[0].status, "already-sent-this-week");
  assert.equal(sent.length, 1);
});

test("operations API exposes the run and staff status routes", async () => {
  const SECRET = "synthetic-operations-secret";
  const seconds = Math.floor(MONDAY_10AM_ET.getTime() / 1000);
  const payload = Buffer.from(JSON.stringify({
    aud: "bhw-operations-cloud", iss: "bhw-crewhq", sub: "crew:synthetic-ops",
    staffId: "synthetic-ops", name: "Synthetic Operator", role: "operations-manager",
    iat: seconds - 10, exp: seconds + 300,
  })).toString("base64url");
  const staff = `Bearer ${payload}.${crypto.createHmac("sha256", SECRET).update(payload).digest("base64url")}`;
  const calls = [];
  const checkinOutreach = {
    config: { enabled: true, syntheticOnly: true },
    async run(header) { calls.push(["run", header]); return { week: "2026-W49", processed: 1, results: [] }; },
    async status() { calls.push(["status"]); return { week: "2026-W49", patients: [] }; },
  };
  const app = createOperationsApp({ repository: {}, checkinOutreach, environment: {
    ALLOWED_ORIGINS: "https://crewhq.bhwmedical.org", CREWOS_OPERATIONS_TOKEN_SECRET: SECRET,
  }, now: () => MONDAY_10AM_ET });
  const call = (path, method, authorization) => app(new Request(`https://operations.example${path}`, { method, headers: { Authorization: authorization } }));

  const health = await (await call("/health", "GET", "")).json();
  assert.equal(health.weeklyCheckinOutreachEnabled, true);
  assert.equal(health.weeklyCheckinOutreachSyntheticOnly, true);
  assert.equal((await call("/v1/workflow/weekly-checkins/run", "POST", "Bearer oidc")).status, 200);
  assert.deepEqual(calls[0], ["run", "Bearer oidc"]);
  assert.equal((await call("/v1/weekly-checkins/status", "GET", "")).status, 401);
  assert.equal((await call("/v1/weekly-checkins/status", "GET", staff)).status, 200);

  const bare = createOperationsApp({ repository: {}, environment: {}, now: () => MONDAY_10AM_ET });
  assert.equal((await bare(new Request("https://operations.example/v1/workflow/weekly-checkins/run", { method: "POST" }))).status, 503);
});
