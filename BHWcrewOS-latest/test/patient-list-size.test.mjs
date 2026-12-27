import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";

const require = createRequire(import.meta.url);
const libPath = require.resolve("../netlify/functions/_lib.js");
const cloudPath = require.resolve("../netlify/functions/lib/cloud-patients.js");
const patientsPath = require.resolve("../netlify/functions/patients.js");
const NETLIFY_REPLY_LIMIT = 6 * 1024 * 1024;

function loadHandler(patients, session = { staffId: "staff-synthetic" }) {
  const cloud = require(cloudPath);
  require.cache[libPath] = { id: libPath, filename: libPath, loaded: true, exports: { getSession: () => session, json: (statusCode, body) => ({ statusCode, body: JSON.stringify(body) }) } };
  require.cache[cloudPath] = { id: cloudPath, filename: cloudPath, loaded: true, exports: { ...cloud, listCloudPatients: async () => patients.map(cloud.legacyPatient) } };
  delete require.cache[patientsPath];
  const { handler } = require(patientsPath);
  for (const path of [libPath, cloudPath, patientsPath]) delete require.cache[path];
  return (body) => handler({ httpMethod: "POST", body: JSON.stringify(body) });
}

const synthetic = (n) => ({
  bhwPatientId: `BHW${String(n).padStart(4, "0")}`, legalFirstName: "Synthetic", legalLastName: `Patient${n}`,
  dateOfBirth: "1980-01-01", mrn: `MRN-${n}`, patientStatus: "active", primaryPayer: "CareFirst BCBS", memberId: `TEST${n}`,
  coverageRecords: [{ coverageOrder: "primary", payerName: "CareFirst BCBS", memberId: `TEST${n}`, notes: "x".repeat(2000) }],
  clinicalSnapshot: { updatedAt: "2026-12-01", allergies: "none", medications: "Lisinopril 10 mg", icds: [{ code: "I10", label: "Hypertension", history: "x".repeat(500) }] },
});

test("the patient list stays under Netlify's reply limit for a full practice", async () => {
  const patients = Array.from({ length: 3000 }, (_, n) => synthetic(n));
  const cloud = require(cloudPath);
  assert.ok(Buffer.byteLength(JSON.stringify(patients.map(cloud.legacyPatient))) > NETLIFY_REPLY_LIMIT, "whole records would be too large");
  const response = await loadHandler(patients)({ action: "list" });
  assert.equal(response.statusCode, 200);
  assert.equal(JSON.parse(response.body).patients.length, 3000);
  assert.ok(Buffer.byteLength(response.body) < NETLIFY_REPLY_LIMIT / 2);
});

test("the list keeps each field the patient pickers read, and leaves out the rest", async () => {
  const response = await loadHandler([synthetic(0)])({ action: "list" });
  assert.deepEqual(JSON.parse(response.body).patients, [{
    id: "BHW0000", bhwPatientId: "BHW0000", bhwId: "BHW0000", name: "Synthetic Patient0", dob: "1980-01-01", chart: "MRN-0",
    insurance: "CareFirst BCBS", memberId: "TEST0", status: "active", selectable: true, snapshot: "2026-12-01",
    allergies: "none", meds: "Lisinopril 10 mg", icds: [{ code: "I10", label: "Hypertension" }],
  }]);
  const maryland = await readFile(new URL("../assets/maryland-medication-core.mjs", import.meta.url), "utf8")
    + await readFile(new URL("../assets/maryland-medication-studio.mjs", import.meta.url), "utf8")
    + await readFile(new URL("../assets/maryland-medication-pdf.mjs", import.meta.url), "utf8");
  const sent = Object.keys(JSON.parse(response.body).patients[0]);
  for (const [, key] of maryland.matchAll(/\bpatient\??\.([A-Za-z]+)/g)) assert.ok(sent.includes(key), `the Maryland forms read patient.${key}`);
});

test("the list still needs a CrewOS sign-in", async () => {
  assert.equal((await loadHandler([], null)({ action: "list" })).statusCode, 401);
});
