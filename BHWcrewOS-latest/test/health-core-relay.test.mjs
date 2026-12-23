import assert from "node:assert/strict";
import test from "node:test";
import { createOperationsApp } from "../cloud/operations-api/app.mjs";
import { createHealthCoreRelay, healthCoreRelayBase } from "../cloud/operations-api/health-core-relay.mjs";

const SECRET = "relay-test-secret-value-0123456789";
const HC = "https://health-core.example.run.app";
const PATIENT_TOKEN = "Bearer fake-patient-token-for-bhw9990-abcdef";
const baseEnv = { CARE_CONNECT_PATIENT_IDENTITY_SECRET: SECRET, HEALTH_CORE_RELAY_URL: HC };

function appWith(environment, calls = []) {
  const fetchImpl = async (target, init) => {
    calls.push({ target, init });
    return new Response(JSON.stringify({ ok: true, echo: init.method }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const healthCoreRelay = createHealthCoreRelay({ environment, fetchImpl, identityToken: async (audience) => `id-token-for-${audience}` });
  return createOperationsApp({ repository: {}, environment, healthCoreRelay });
}

function relayRequest(method = "GET", { path = "/v1/health-core-relay/patient-portal/BHW9990/nutrition-intake", headers = {}, body } = {}) {
  return new Request(`https://ops.example${path}`, {
    method,
    headers: {
      Authorization: PATIENT_TOKEN,
      "X-BHW-Relay-Authorization": `Bearer ${SECRET}`,
      "X-BHW-Client-Id": "care-connect",
      ...headers,
    },
    ...(body !== undefined ? { body } : {}),
  });
}

test("relay forwards GET with the patient token and its own Google identity", async () => {
  const calls = [];
  const response = await appWith(baseEnv, calls)(relayRequest("GET"));
  assert.equal(response.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].target, `${HC}/v1/patient-portal/BHW9990/nutrition-intake`);
  assert.equal(calls[0].init.headers.Authorization, PATIENT_TOKEN);
  assert.equal(calls[0].init.headers["X-Serverless-Authorization"], `Bearer id-token-for-${HC}`);
});

test("relay forwards PUT bodies unchanged", async () => {
  const calls = [];
  const payload = JSON.stringify({ action: "save-progress", expectedRevision: 0 });
  const response = await appWith(baseEnv, calls)(relayRequest("PUT", { body: payload, headers: { "Content-Type": "application/json" } }));
  assert.equal(response.status, 200);
  assert.equal(calls[0].init.body, payload);
});

test("relay is off unless HEALTH_CORE_RELAY_URL is set", async () => {
  const calls = [];
  const response = await appWith({ CARE_CONNECT_PATIENT_IDENTITY_SECRET: SECRET }, calls)(relayRequest("GET"));
  assert.equal(response.status, 503);
  assert.equal(calls.length, 0);
});

test("relay refuses a wrong caller secret, a missing patient token, other paths and methods", async () => {
  const calls = [];
  const app = appWith(baseEnv, calls);
  assert.equal((await app(relayRequest("GET", { headers: { "X-BHW-Relay-Authorization": "Bearer wrong" } }))).status, 401);
  assert.equal((await app(relayRequest("GET", { headers: { Authorization: "" } }))).status, 401);
  assert.equal((await app(relayRequest("DELETE"))).status, 405);
  const other = await app(relayRequest("GET", { path: "/v1/health-core-relay/patients/BHW9990/nutrition-intelligence" }));
  assert.notEqual(other.status, 200);
  assert.equal(calls.length, 0);
});

test("relay base must be plain https", () => {
  assert.equal(healthCoreRelayBase("http://x.example"), "");
  assert.equal(healthCoreRelayBase("https://x.example/path?q=1"), "");
  assert.equal(healthCoreRelayBase("https://x.example/"), "https://x.example");
});
