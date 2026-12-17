import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  createPermission,
  creationKeyFor,
  listPatientsWithRetry,
  resetCreationKey,
} from "../provider/encounter-create-guard.mjs";

function keyMaker() {
  let count = 0;
  return () => `key-${++count}`;
}

test("a retry of the same visit keeps its creation key", () => {
  const state = { key: "", fingerprint: "" };
  const make = keyMaker();
  const draft = { bhwPatientId: "BHW0000", completedAt: "2026-12-08T15:43:00.000Z" };
  assert.equal(creationKeyFor(state, draft, make), "key-1");
  assert.equal(creationKeyFor(state, { ...draft }, make), "key-1");
});

test("a second visit in the same window gets a new creation key", () => {
  const state = { key: "", fingerprint: "" };
  const make = keyMaker();
  const first = creationKeyFor(state, { bhwPatientId: "BHW0000", completedAt: "2026-12-08T15:43:00.000Z" }, make);
  const laterTime = creationKeyFor(state, { bhwPatientId: "BHW0000", completedAt: "2026-12-08T16:16:00.000Z" }, make);
  const otherPatient = creationKeyFor(state, { bhwPatientId: "BHW0002", completedAt: "2026-12-08T16:16:00.000Z" }, make);
  assert.equal(new Set([first, laterTime, otherPatient]).size, 3);
});

test("reset clears the key so the next packet starts fresh", () => {
  const state = { key: "", fingerprint: "" };
  const make = keyMaker();
  const draft = { bhwPatientId: "BHW0000", completedAt: "2026-12-08T15:43:00.000Z" };
  creationKeyFor(state, draft, make);
  resetCreationKey(state);
  assert.equal(creationKeyFor(state, draft, make), "key-2");
});

test("a real-patient create is allowed when the list fails but Google Cloud is connected", () => {
  const result = createPermission({ bhwPatientId: "bhw1234", cloudReady: true, registryReady: false });
  assert.equal(result.ok, true);
  assert.equal(result.verifiedBy, "cloud-on-create");
});

test("a real-patient create still stops when Google Cloud is not connected", () => {
  const result = createPermission({ bhwPatientId: "BHW1234", cloudReady: false, registryReady: false });
  assert.equal(result.ok, false);
  assert.match(result.message, /not connected/);
});

test("when the list loaded, the ID must be on it", () => {
  const patients = [{ bhwPatientId: "BHW1234" }];
  assert.equal(createPermission({ bhwPatientId: "BHW1234", cloudReady: true, registryReady: true, patients }).ok, true);
  assert.equal(createPermission({ bhwPatientId: "BHW9998", cloudReady: true, registryReady: true, patients }).ok, false);
});

test("the test patient and the ID format behave as before", () => {
  assert.equal(createPermission({ bhwPatientId: "BHW0000", cloudReady: false, registryReady: false }).ok, true);
  assert.equal(createPermission({ bhwPatientId: "1234", cloudReady: true, registryReady: true }).ok, false);
  assert.equal(createPermission({ bhwPatientId: "", cloudReady: true, registryReady: true }).ok, false);
});

test("the registry list is tried again after one failure", async () => {
  let calls = 0;
  const client = {
    async listPatients() {
      calls += 1;
      if (calls === 1) throw Object.assign(new Error("Patient Registry returned 503"), { status: 503 });
      return [{ bhwPatientId: "BHW0000" }];
    },
  };
  const list = await listPatientsWithRetry(client, { wait: async () => {} });
  assert.equal(calls, 2);
  assert.deepEqual(list, [{ bhwPatientId: "BHW0000" }]);
});

test("a slow registry list times out instead of hanging", async () => {
  const client = { listPatients: () => new Promise(() => {}) };
  await assert.rejects(
    listPatientsWithRetry(client, { attempts: 1, timeoutMs: 20 }),
    /timed out/,
  );
});

test("a signed-out session is not retried", async () => {
  let calls = 0;
  const client = {
    async listPatients() {
      calls += 1;
      throw Object.assign(new Error("sign in again"), { status: 401 });
    },
  };
  await assert.rejects(listPatientsWithRetry(client, { wait: async () => {} }), /sign in again/);
  assert.equal(calls, 1);
});

test("the workflow page uses the guard and no longer blocks on the list", async () => {
  const source = await readFile(new URL("../provider/workflow-app.mjs", import.meta.url), "utf8");
  assert.match(source, /from "\.\/encounter-create-guard\.mjs"/);
  assert.match(source, /creationKeyFor\(encounterCreation, draft\)/);
  assert.doesNotMatch(source, /encounterCreationKey/);
  assert.doesNotMatch(source, /only reserved test ID <b>BHW0000<\/b> may create/);
});
