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
