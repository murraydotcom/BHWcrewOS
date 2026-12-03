import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import {
  buildCharmEntryPackets,
  careCharmPacketCodes,
  charmEntryCsv,
  codesFromPath,
  diagnosesFrom,
  monthEndDate,
} from "../engine/care-charm-packet.mjs";

const require = createRequire(import.meta.url);

// Only the reserved synthetic patient is used here.
const PATIENT = "BHW0000";
// A checksum-valid test NPI (not a real provider).
const NPI = "1234567893";

function row({
  id,
  program,
  billingPath,
  minutes = 0,
  icd = "E11.9; I10",
  status = "Complete",
  missing = ["claim processing"],
  blockers = [],
  evidence = {},
  payer = "Synthetic Medicare",
  memberId = "SYNTHETIC-MBI",
} = {}) {
  return {
    id,
    bhwPatientId: PATIENT,
    patientName: "Synthetic Patient",
    program,
    status,
    serviceMonth: "2026-11-01",
    minutes,
    icd,
    activities: `${program} synthetic activity`,
    payer,
    memberId,
    hasMbi: true,
    billingReadinessEvidence: { billingPath, providerReviewedAt: "2026-11-28", ...evidence },
    billingReadiness: { state: blockers.length ? "blocked" : "ready", missing, blockers },
  };
}

const config = { serviceMonth: "2026-11", renderingProviderName: "Synthetic Provider", renderingProviderNpi: NPI };

test("parses codes and ICD-10 lists the way staff type them", () => {
  assert.deepEqual(codesFromPath("CCM 99490 + 99439"), ["99490", "99439"]);
  assert.deepEqual(diagnosesFrom("e119, I10 | F32.A"), ["E11.9", "I10", "F32.A"]);
  assert.equal(monthEndDate("2026-11"), "2026-11-30");
});

test("a complete CCM month becomes one ready Charm packet with month-end date of service", () => {
  const batch = buildCharmEntryPackets([row({ id: "log-1", program: "CCM", billingPath: "99490", minutes: 25 })], config);
  assert.equal(batch.dateOfService, "2026-11-30");
  assert.equal(batch.summary.ready, 1);
  const [packet] = batch.packets;
  assert.equal(packet.status, "ready");
  assert.deepEqual(packet.lines.map((line) => [line.code, line.units]), [["99490", 1]]);
  assert.deepEqual(packet.diagnoses, ["E11.9", "I10"]);
  assert.equal(packet.charmDraft.schema, "bhw-charm-draft/v1");
  assert.equal(packet.charmDraft.approved, false);
  assert.deepEqual(packet.charmDraft.codes, ["99490"]);
  assert.match(packet.note, /Care management services, November 2026/);
});

test("CCM needs two chronic conditions", () => {
  const batch = buildCharmEntryPackets([row({ id: "log-1", program: "CCM", billingPath: "99490", minutes: 25, icd: "E11.9" })], config);
  assert.equal(batch.packets[0].status, "held");
  assert.match(batch.packets[0].holds.join(" "), /at least 2 chronic condition/);
});

test("add-on units are counted only when the billing path names them", () => {
  const named = buildCharmEntryPackets([row({ id: "log-1", program: "CCM", billingPath: "99490 99439", minutes: 65 })], config);
  assert.deepEqual(named.packets[0].lines.map((line) => [line.code, line.units]), [["99490", 1], ["99439", 2]]);
  const unnamed = buildCharmEntryPackets([row({ id: "log-1", program: "CCM", billingPath: "99490", minutes: 45 })], config);
  assert.deepEqual(unnamed.packets[0].lines.map((line) => line.code), ["99490"]);
  assert.match(unnamed.packets[0].warnings.join(" "), /could support 1 unit of 99439/);
});

test("short minutes, open gaps and unfinished rows hold the packet", () => {
  const batch = buildCharmEntryPackets([
    row({ id: "log-1", program: "PCM", billingPath: "99424", minutes: 12, icd: "E11.9" }),
    row({ id: "log-2", program: "RPM", billingPath: "99454", evidence: { deviceDataDays: 20 }, status: "In progress", missing: ["provider review"] }),
  ], config);
  const holds = batch.packets[0].holds.join(" ");
  assert.equal(batch.packets[0].status, "held");
  assert.match(holds, /99424 needs 30 minutes; 12 documented/);
  assert.match(holds, /RPM is not marked Complete/);
  assert.match(holds, /RPM is missing provider review/);
});

test("APCM with CCM in the same month is held; APCM with a BHI add-on is ready", () => {
  const overlap = buildCharmEntryPackets([
    row({ id: "log-1", program: "APCM", billingPath: "G0557" }),
    row({ id: "log-2", program: "CCM", billingPath: "99490", minutes: 25 }),
  ], config);
  assert.match(overlap.packets[0].holds.join(" "), /APCM can't be billed in the same month as CCM/);

  const paired = buildCharmEntryPackets([
    row({ id: "log-1", program: "APCM", billingPath: "G0557" }),
    row({ id: "log-2", program: "BHI", billingPath: "G0570", minutes: 22, icd: "F41.1" }),
  ], config);
  assert.equal(paired.packets[0].status, "ready");
  assert.deepEqual(paired.packets[0].lines.map((line) => line.code), ["G0557", "G0570"]);
});

test("G0558 waits on QMB status and is held when the row says not QMB", () => {
  const unknown = buildCharmEntryPackets([row({ id: "log-1", program: "APCM", billingPath: "G0558" })], config);
  assert.equal(unknown.packets[0].status, "ready");
  assert.match(unknown.packets[0].warnings.join(" "), /confirm QMB status/);
  const notQmb = buildCharmEntryPackets([row({ id: "log-1", program: "APCM", billingPath: "G0558", evidence: { qmbStatus: "not QMB" } })], config);
  assert.equal(notQmb.packets[0].status, "held");
});

test("missing insurance, bad setup and TCM rows are reported, not entered", () => {
  const batch = buildCharmEntryPackets([
    row({ id: "log-1", program: "CCM", billingPath: "99490", minutes: 25, payer: "", memberId: "" }),
    row({ id: "log-2", program: "TCM", billingPath: "99495" }),
  ], { ...config, renderingProviderNpi: "1234567890", dateOfService: "2026-12-01" });
  assert.deepEqual(batch.setupHolds, [
    "The date of service must fall inside the service month.",
    "Enter a valid 10-digit provider NPI.",
  ]);
  assert.equal(batch.summary.ready, 0);
  assert.match(batch.packets[0].holds.join(" "), /Insurance isn't on the Patient Registry record/);
  assert.equal(batch.skipped[0].program, "TCM");
});

test("the entry sheet lists ready lines and one row per held patient", () => {
  const ready = buildCharmEntryPackets([row({ id: "log-1", program: "CCM", billingPath: "99490 99439", minutes: 45 })], config);
  const sheet = charmEntryCsv(ready).split("\r\n");
  assert.equal(sheet.length, 3);
  assert.match(sheet[0], /^service_month,date_of_service,patient_name,bhw_patient_id,payer,member_id/);
  assert.match(sheet[1], /99490,1,45,,E11.9 I10,ready-to-enter-in-charm/);
  assert.match(sheet[2], /99439,1,45/);

  const held = buildCharmEntryPackets([row({ id: "log-1", program: "CCM", billingPath: "99490", minutes: 5 })], config);
  const heldSheet = charmEntryCsv(held).split("\r\n");
  assert.equal(heldSheet.length, 2);
  assert.match(heldSheet[1], /held/);
});

test("minute and device-day thresholds match the care log's own code table", () => {
  const { _test } = require("../netlify/functions/care-log-data.js");
  for (const [code, rule] of Object.entries(careCharmPacketCodes._baseRules)) {
    const requirement = _test.codeRequirement(code);
    if (requirement.minutes) assert.equal(rule.minutes, requirement.minutes, `${code} minutes`);
    if (requirement.deviceDays) assert.equal(rule.deviceDays, requirement.deviceDays, `${code} device days`);
  }
});
