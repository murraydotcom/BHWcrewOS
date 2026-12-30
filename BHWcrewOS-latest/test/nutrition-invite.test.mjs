import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const libPath = require.resolve("../netlify/functions/_lib.js");
const handlerPath = require.resolve("../netlify/functions/nutrition-invite.js");

function memoryStore() {
  const data = new Map();
  return {
    data,
    async setJSON(key, value) { data.set(key, JSON.parse(JSON.stringify(value))); },
    async get(key) { return data.has(key) ? JSON.parse(JSON.stringify(data.get(key))) : null; },
  };
}

function load({ signedIn = true, env = {}, fetchImpl } = {}) {
  require.cache[libPath] = {
    id: libPath, filename: libPath, loaded: true,
    exports: {
      getSession: () => (signedIn ? { staffId: "synthetic-staff", name: "Synthetic Staff" } : null),
      json: (statusCode, body) => ({ statusCode, body: JSON.stringify(body) }),
    },
  };
  delete require.cache[handlerPath];
  const store = memoryStore();
  const calls = [];
  const fetcher = fetchImpl || (async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, json: async () => ({ sourceTrackingId: "track-synthetic", data: "Service OK" }) };
  });
  const handler = require(handlerPath).makeHandler({ storeFactory: () => store, fetchImpl: fetcher, env });
  const run = async (body, headers = {}) => {
    const res = await handler({ httpMethod: "POST", headers, body: JSON.stringify(body) });
    return { status: res.statusCode, body: JSON.parse(res.body) };
  };
  return { run, store, calls };
}

const LIVE_ENV = {
  NUTRITION_INVITE_SEND_ENABLED: "true",
  PAUBOX_API_KEY: "synthetic-key",
  PAUBOX_FROM: "care@example.test",
  NUTRITION_INVITE_TEST_RECIPIENTS: "tester@example.test",
};
const base = { action: "create", patientId: "BHW0000", recipient: "tester@example.test", hours: 72 };

test("a staff session is required", async () => {
  const { run } = load({ signedIn: false });
  assert.equal((await run(base)).status, 401);
});

test("only the synthetic test patient can be invited", async () => {
  const { run, calls } = load({ env: LIVE_ENV });
  const res = await run({ ...base, patientId: "BHW1234", send: true });
  assert.equal(res.status, 403);
  assert.equal(calls.length, 0);
});

test("without send switched on the invite is a preview and nothing is sent", async () => {
  const { run, calls, store } = load({ env: { ...LIVE_ENV, NUTRITION_INVITE_SEND_ENABLED: "" } });
  const res = await run({ ...base, send: true });
  assert.equal(res.status, 200);
  assert.equal(res.body.sent, false);
  assert.equal(calls.length, 0);
  assert.match(res.body.portalUrl, /^https:\/\/mybhw\.com\/patient\?invite=[A-Za-z0-9_-]{43}$/);
  const [record] = [...store.data.values()];
  assert.equal(record.status, "preview");
  assert.equal(JSON.stringify(record).includes("tester@example.test"), false, "the email address is not stored");
});

test("an address off the test list is not sent to", async () => {
  const { run, calls } = load({ env: LIVE_ENV });
  const res = await run({ ...base, recipient: "someone@example.test", send: true });
  assert.equal(res.body.sent, false);
  assert.equal(calls.length, 0);
});

test("a live test send goes to Paubox from the server with no PHI in the message", async () => {
  const { run, calls } = load({ env: LIVE_ENV });
  const res = await run({ ...base, send: true });
  assert.equal(res.status, 200);
  assert.equal(res.body.sent, true);
  assert.equal(res.body.pauboxTrackingId, "track-synthetic");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.paubox.com/v1/email/messages");
  assert.equal(calls[0].init.headers.Authorization, "Bearer synthetic-key");
  const message = JSON.parse(calls[0].init.body).data.message;
  assert.equal(message.allowNonTLS, false);
  const visible = `${message.headers.subject} ${message.content["text/plain"]} ${message.content["text/html"]}`;
  for (const word of ["BHW0000", "nutrition", "Nutrition", "Alex", "Rivera"]) {
    assert.equal(visible.includes(word), false, `${word} stays out of the email`);
  }
  assert.ok(message.content["text/plain"].includes(res.body.portalUrl));
});

test("Paubox failure is reported and the link is marked failed", async () => {
  const { run, store } = load({
    env: LIVE_ENV,
    fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({}) }),
  });
  const res = await run({ ...base, send: true });
  assert.equal(res.status, 502);
  const [record] = [...store.data.values()];
  assert.equal(record.status, "send_failed");
});

test("revoked and preview links fail the mybhw.com check, sent links pass", async () => {
  const env = { ...LIVE_ENV, NUTRITION_INVITE_CHECK_SECRET: "synthetic-secret" };
  const { run } = load({ env });
  const sent = await run({ ...base, send: true });
  const token = new URL(sent.body.portalUrl).searchParams.get("invite");
  const header = { "x-bhw-invite-check": "synthetic-secret" };

  assert.equal((await run({ action: "check", token }, { "x-bhw-invite-check": "wrong" })).status, 401);
  const ok = await run({ action: "check", token }, header);
  assert.deepEqual([ok.body.usable, ok.body.patientId], [true, "BHW0000"]);

  assert.equal((await run({ action: "revoke", token, patientId: "BHW0000" })).body.invite.status, "revoked");
  assert.equal((await run({ action: "check", token }, header)).body.usable, false);

  const preview = await run({ ...base });
  const previewToken = new URL(preview.body.portalUrl).searchParams.get("invite");
  assert.equal((await run({ action: "check", token: previewToken }, header)).body.usable, false);
});

test("the mybhw.com check stays closed until its secret is set", async () => {
  const { run } = load({ env: LIVE_ENV });
  assert.equal((await run({ action: "check", token: "x".repeat(43) })).status, 503);
});

test("the request's Blobs access is connected before the store opens", async () => {
  require.cache[libPath] = {
    id: libPath, filename: libPath, loaded: true,
    exports: {
      getSession: () => ({ staffId: "synthetic-staff" }),
      json: (statusCode, body) => ({ statusCode, body: JSON.stringify(body) }),
    },
  };
  delete require.cache[handlerPath];
  const order = [];
  const store = memoryStore();
  const handler = require(handlerPath).makeHandler({
    storeFactory: () => { order.push("store"); return store; },
    connect: (event) => order.push(event.blobs),
    env: {},
  });
  const res = await handler({ httpMethod: "POST", headers: {}, blobs: "synthetic-blobs-context", body: JSON.stringify({ ...base }) });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(order, ["synthetic-blobs-context", "store"]);
});

// ---- Real patients that staff pick ----

const REAL_ENV = { ...LIVE_ENV, NUTRITION_INVITE_REAL_PATIENTS_ENABLED: "true", URL: "https://crew.example.test" };
const REGISTRY = "https://crew.example.test/.netlify/functions/patient-registry";
const syntheticRealPatient = { bhwPatientId: "BHW9001", legalFirstName: "Synthetic", legalLastName: "Picked", email: "picked@example.test" };

const CONSENT_ON_FILE = { consentStatus: "current", consentedAt: "2026-12-01T15:00:00.000Z", consentEvidenceReference: "SYNTHETIC-CONSENT-1" };

function realFetch({ patient = syntheticRealPatient, access = { portalAccessStatus: "invited", preferredChannel: "email", ...CONSENT_ON_FILE }, registryStatus = 200, saveResults = [] } = {}) {
  const calls = [];
  const saves = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url === REGISTRY) {
      const body = JSON.parse(init.body);
      if (registryStatus !== 200) return { ok: false, status: registryStatus, json: async () => ({}) };
      if (body.action === "list") return { ok: true, status: 200, json: async () => ({ patients: patient ? [patient] : [] }) };
      if (body.action === "portal-access") return { ok: true, status: 200, json: async () => ({ access }) };
      if (body.action === "save-portal-access") {
        saves.push(body);
        const result = saveResults[saves.length - 1] || { status: 200, error: "" };
        return { ok: result.status === 200, status: result.status, json: async () => (result.status === 200 ? { access: body.access } : { error: result.error }) };
      }
    }
    return { ok: true, status: 200, json: async () => ({ sourceTrackingId: "track-real" }) };
  };
  return { calls, saves, fetchImpl };
}

const realBase = { action: "create", patientId: "BHW9001", hours: 72 };
const staffHeaders = { authorization: "Bearer synthetic-crew-token" };

test("real patients stay off until the switch is on", async () => {
  const { calls, fetchImpl } = realFetch();
  const { run } = load({ env: LIVE_ENV, fetchImpl });
  const res = await run({ ...realBase, send: true }, staffHeaders);
  assert.equal(res.status, 403);
  assert.equal(calls.length, 0);
});

test("a picked patient's preview uses the registry address, not one from the page", async () => {
  const { calls, fetchImpl } = realFetch();
  const { run } = load({ env: REAL_ENV, fetchImpl });
  const res = await run({ ...realBase, recipient: "someone-else@example.test" }, staffHeaders);
  assert.equal(res.status, 200);
  assert.equal(res.body.sent, false);
  assert.equal(res.body.recipient, "picked@example.test");
  assert.deepEqual(res.body.pauboxPayload.data.message.recipients, ["picked@example.test"]);
  assert.equal(calls[0].init.headers.Authorization, "Bearer synthetic-crew-token");
  assert.ok(calls.every((call) => call.url === REGISTRY), "a preview never reaches Paubox");
});

test("a picked patient's send needs the previewed address confirmed", async () => {
  const { calls, fetchImpl } = realFetch();
  const { run, store } = load({ env: REAL_ENV, fetchImpl });
  const unconfirmed = await run({ ...realBase, send: true }, staffHeaders);
  assert.equal(unconfirmed.body.sent, false);
  assert.match(unconfirmed.body.reason, /Preview the email first/);

  const sent = await run({ ...realBase, send: true, confirmRecipient: "picked@example.test" }, staffHeaders);
  assert.equal(sent.status, 200);
  assert.equal(sent.body.sent, true);
  assert.equal(sent.body.invite.patientId, "BHW9001");
  const paubox = calls.filter((call) => call.url !== REGISTRY);
  assert.equal(paubox.length, 1);
  const text = JSON.parse(paubox[0].init.body).data.message.content["text/plain"];
  assert.doesNotMatch(text, /Synthetic|Picked|BHW9001|nutrition/i);
  const stored = [...store.data.values()].find((record) => record.status === "sent");
  assert.equal(stored.patientId, "BHW9001");
  assert.equal(JSON.stringify(stored).includes("picked@example.test"), false);
});

test("a picked patient needs an email on file and mybhw.com access that can open the link", async () => {
  const noEmail = realFetch({ patient: { ...syntheticRealPatient, email: "" } });
  assert.equal((await load({ env: REAL_ENV, fetchImpl: noEmail.fetchImpl }).run(realBase, staffHeaders)).status, 400);

  const notInvited = realFetch({ access: { portalAccessStatus: "not-invited", consentStatus: "current" } });
  assert.equal((await load({ env: REAL_ENV, fetchImpl: notInvited.fetchImpl }).run(realBase, staffHeaders)).status, 409);

  const noConsent = realFetch({ access: { portalAccessStatus: "active", consentStatus: "revoked" } });
  assert.equal((await load({ env: REAL_ENV, fetchImpl: noConsent.fetchImpl }).run(realBase, staffHeaders)).status, 409);

  const text = realFetch({ access: { portalAccessStatus: "active", preferredChannel: "sms", ...CONSENT_ON_FILE } });
  assert.equal((await load({ env: REAL_ENV, fetchImpl: text.fetchImpl }).run(realBase, staffHeaders)).status, 409);

  const missing = realFetch({ patient: null });
  assert.equal((await load({ env: REAL_ENV, fetchImpl: missing.fetchImpl }).run(realBase, staffHeaders)).status, 404);

  const down = realFetch({ registryStatus: 500 });
  assert.equal((await load({ env: REAL_ENV, fetchImpl: down.fetchImpl }).run(realBase, staffHeaders)).status, 502);

  const bad = realFetch();
  assert.equal((await load({ env: REAL_ENV, fetchImpl: bad.fetchImpl }).run({ ...realBase, patientId: "SYN-0001" }, staffHeaders)).status, 400);
});

test("BHW0000 keeps the test recipient list", async () => {
  const { fetchImpl } = realFetch();
  const { run } = load({ env: REAL_ENV, fetchImpl });
  const res = await run({ ...base, recipient: "not-on-list@example.test", send: true });
  assert.equal(res.body.sent, false);
  assert.match(res.body.reason, /test recipient list/);
});

// ---- Sending turns on mybhw.com access itself ----

const notYetOn = { portalAccessStatus: "approved", preferredChannel: "email", ...CONSENT_ON_FILE };

test("a send to a patient not yet invited turns their access on around the email", async () => {
  const { calls, saves, fetchImpl } = realFetch({ access: notYetOn });
  const { run } = load({ env: REAL_ENV, fetchImpl });
  const preview = await run(realBase, staffHeaders);
  assert.equal(preview.body.sent, false);
  assert.match(preview.body.accessNote, /turns on this patient's mybhw.com access/);
  assert.equal(saves.length, 0, "a preview saves nothing");

  const sent = await run({ ...realBase, send: true, confirmRecipient: "picked@example.test" }, staffHeaders);
  assert.equal(sent.status, 200);
  assert.equal(sent.body.sent, true);
  assert.equal(sent.body.accessTurnedOn, true);
  assert.equal(saves.length, 2);
  assert.deepEqual(saves[0].access, { portalAccessStatus: "approved", allowlisted: true, preferredChannel: "email", contactVerificationConfirmed: true });
  assert.deepEqual(saves[1].access, { portalAccessStatus: "invited", invitationDeliveryConfirmed: true });
  const order = calls.map((call) => (call.url === REGISTRY ? JSON.parse(call.init.body).action : "paubox"));
  assert.deepEqual(order.slice(-3), ["save-portal-access", "paubox", "save-portal-access"], "verified before the email, invited after Paubox takes it");
});

test("an email that isn't one current contact stops the send before Paubox", async () => {
  const { calls, fetchImpl } = realFetch({ access: { ...notYetOn, portalAccessStatus: "not-invited" }, saveResults: [{ status: 409, error: "the selected channel must resolve to exactly one current Patient Registry contact" }] });
  const { run } = load({ env: REAL_ENV, fetchImpl });
  const res = await run({ ...realBase, send: true, confirmRecipient: "picked@example.test" }, staffHeaders);
  assert.equal(res.status, 409);
  assert.equal(res.body.fix, "registry");
  assert.match(res.body.error, /Nothing was sent\. The email on this patient's record isn't ready for sign-in/);
  assert.equal(calls.filter((call) => call.url !== REGISTRY).length, 0);
});

test("no consent on file, or paused access, stops before anything is saved or sent", async () => {
  for (const access of [{ portalAccessStatus: "approved", preferredChannel: "email", consentStatus: "current" }, { ...notYetOn, portalAccessStatus: "paused" }]) {
    const { calls, saves, fetchImpl } = realFetch({ access });
    const res = await load({ env: REAL_ENV, fetchImpl }).run({ ...realBase, send: true, confirmRecipient: "picked@example.test" }, staffHeaders);
    assert.equal(res.status, 409);
    assert.equal(res.body.fix, "registry");
    assert.equal(saves.length, 0);
    assert.equal(calls.filter((call) => call.url !== REGISTRY).length, 0);
  }
});

test("a staff role that can't approve access gets a plain answer and nothing is sent", async () => {
  const { calls, fetchImpl } = realFetch({ access: notYetOn, saveResults: [{ status: 403, error: "forbidden" }] });
  const res = await load({ env: REAL_ENV, fetchImpl }).run({ ...realBase, send: true, confirmRecipient: "picked@example.test" }, staffHeaders);
  assert.equal(res.status, 403);
  assert.match(res.body.error, /provider or manager/);
  assert.equal(calls.filter((call) => call.url !== REGISTRY).length, 0);
});

test("if marking invited fails after the email went, the answer says the link won't open yet", async () => {
  const { fetchImpl } = realFetch({ access: notYetOn, saveResults: [{ status: 200 }, { status: 500, error: "down" }] });
  const res = await load({ env: REAL_ENV, fetchImpl }).run({ ...realBase, send: true, confirmRecipient: "picked@example.test" }, staffHeaders);
  assert.equal(res.status, 200);
  assert.equal(res.body.sent, true);
  assert.equal(res.body.accessTurnedOn, false);
  assert.match(res.body.accessWarning, /The email went out, but mybhw.com access couldn't be turned on/);
});

test("a patient already invited or active is sent to without touching their access", async () => {
  const { saves, fetchImpl } = realFetch({ access: { portalAccessStatus: "active", preferredChannel: "email", ...CONSENT_ON_FILE } });
  const res = await load({ env: REAL_ENV, fetchImpl }).run({ ...realBase, send: true, confirmRecipient: "picked@example.test" }, staffHeaders);
  assert.equal(res.body.sent, true);
  assert.equal(saves.length, 0);
});
