const assert = require("node:assert/strict");
const https = require("node:https");
const { EventEmitter } = require("node:events");
const test = require("node:test");
const { sign } = require("../netlify/functions/_lib");
const { handler } = require("../netlify/functions/note-extract");

// Every name, date and number here is made up.
const NOTE = "Patient: Testa Sample, DOB 01/02/1960, chart BHW0000. Knee osteoarthritis M17.11.";
const FOUND = { fields: { patient: "Testa Sample", dob: "1960-01-02" }, icds: [{ code: "M17.11", label: "Knee osteoarthritis" }] };
const KEYS = ["SESSION_SECRET", "USE_GOOGLE_PAPERWORK_EXTRACT", "RCM_CLOUD_API_URL", "CREWHQ_CLOUD_TOKEN_SECRET", "OPENAI_API_KEY"];

// Runs one request with both readers replaced, and reports which one was used.
async function read(t, body, { env = {}, google = () => Response.json({ ok: true, ...FOUND, qa: [], needsInput: [] }), signedIn = true } = {}) {
  const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
  Object.assign(process.env, { SESSION_SECRET: "synthetic-session", RCM_CLOUD_API_URL: "https://cloud.example/", CREWHQ_CLOUD_TOKEN_SECRET: "synthetic-cloud", OPENAI_API_KEY: "synthetic-openai" });
  delete process.env.USE_GOOGLE_PAPERWORK_EXTRACT;
  for (const [key, value] of Object.entries(env)) value === null ? delete process.env[key] : process.env[key] = value;
  const calls = { google: [], openai: [] };
  const fetchMock = t.mock.method(globalThis, "fetch", async (url, options) => { calls.google.push({ url, options }); return google(options); });
  const openaiMock = t.mock.method(https, "request", (options, onResponse) => {
    const request = new EventEmitter();
    request.write = (data) => calls.openai.push({ options, body: JSON.parse(data) });
    request.end = () => {
      const response = Object.assign(new EventEmitter(), { statusCode: 200 });
      onResponse(response);
      response.emit("data", JSON.stringify({ choices: [{ message: { content: JSON.stringify({ patient: "Testa Sample", dob: "1960-01-02", mrn: "", icd10: [{ code: "m17.11", label: "Knee osteoarthritis" }] }) } }] }));
      response.emit("end");
    };
    return request;
  });
  try {
    const authorization = signedIn ? `Bearer ${sign({ staffId: "synthetic-staff", name: "Synthetic Staff", role: "Front Desk", exp: Date.now() + 60_000 })}` : "";
    const response = await handler({ httpMethod: "POST", headers: { authorization }, body: typeof body === "string" ? body : JSON.stringify(body) });
    return { status: response.statusCode, body: JSON.parse(response.body), calls };
  } finally {
    fetchMock.mock.restore(); openaiMock.mock.restore();
    for (const key of KEYS) saved[key] === undefined ? delete process.env[key] : process.env[key] = saved[key];
  }
}
const ON = { USE_GOOGLE_PAPERWORK_EXTRACT: "true" };

test("with the switch missing or off, the note is read by OpenAI as before", async (t) => {
  for (const setting of [null, "", "false", "yes"]) {
    const { status, body, calls } = await read(t, { note: `${NOTE}${"x".repeat(20000)}` }, { env: { USE_GOOGLE_PAPERWORK_EXTRACT: setting } });
    assert.equal(status, 200);
    assert.deepEqual(body, FOUND);
    assert.equal(calls.google.length, 0);
    assert.equal(calls.openai[0].options.hostname, "api.openai.com");
    assert.equal(calls.openai[0].body.messages[1].content.length, 12000);
  }
  const noKey = await read(t, { note: NOTE }, { env: { OPENAI_API_KEY: null } });
  assert.deepEqual([noKey.status, noKey.body.needsKey], [503, true]);
});

test("with the switch on, the whole note goes to Google and the page gets the same shape", async (t) => {
  const note = `${NOTE}${"x".repeat(20000)}END`;
  const { status, body, calls } = await read(t, { note }, { env: { ...ON, OPENAI_API_KEY: null } });
  assert.equal(status, 200);
  assert.deepEqual(body, FOUND);
  assert.equal(calls.openai.length, 0);
  const [{ url, options }] = calls.google;
  assert.equal(url, "https://cloud.example/v1/paperwork/extract");
  assert.deepEqual(JSON.parse(options.body), { note });
  assert.ok(options.signal instanceof AbortSignal);
  const claims = JSON.parse(Buffer.from(options.headers.Authorization.slice(7).split(".")[0], "base64url").toString());
  assert.deepEqual([claims.iss, claims.aud, claims.sub, claims.staffId, claims.role], ["bhw-crewhq", "bhw-rcm-cloud", "crew:synthetic-staff", "synthetic-staff", "Front Desk"]);
});

test("a form type adds the draft answers and what is still needed", async (t) => {
  const qa = [{ id: "hills", status: "missing" }], needsInput = [{ id: "hills", audience: "provider", question: "Hills?" }];
  const { body, calls } = await read(t, { note: NOTE, formType: "mta_mobility_part_b" }, { env: ON, google: () => Response.json({ ...FOUND, qa, needsInput }) });
  assert.equal(JSON.parse(calls.google[0].options.body).formType, "mta_mobility_part_b");
  assert.deepEqual(body, { ...FOUND, formType: "mta_mobility_part_b", qa, needsInput });
});

test("test mode sends only BHW0000 notes to Google", async (t) => {
  const env = { USE_GOOGLE_PAPERWORK_EXTRACT: "Test" };
  const madeUp = await read(t, { note: NOTE }, { env });
  assert.deepEqual([madeUp.calls.google.length, madeUp.calls.openai.length], [1, 0]);
  for (const note of ["Chart BHW0001", "Chart BHW00001", "No chart number"]) {
    const other = await read(t, { note }, { env });
    assert.deepEqual([other.calls.google.length, other.calls.openai.length], [0, 1]);
  }
});

test("when Google fails, staff see an error and the note never goes to OpenAI", async (t) => {
  const down = () => { throw new Error(`private ${NOTE}`); };
  const late = () => { throw new DOMException("late", "TimeoutError"); };
  const answer = (status, body) => () => Response.json(body, { status });
  for (const [google, status, message] of [
    [down, 502, /unavailable/],
    [late, 504, /too long/],
    [answer(504, { error: "The AI reading took too long." }), 504, /too long/],
    [answer(413, { error: "The note is over 250,000 characters." }), 413, /250,000/],
    [answer(429, { error: "The AI reader is busy." }), 429, /busy/],
    [answer(401, { error: "authentication required" }), 502, /unavailable/],
    [answer(404, { error: "not found" }), 502, /unavailable/],
    [answer(500, { error: "service error" }), 502, /unavailable/],
    [() => new Response("<html>"), 502, /unreadable/],
  ]) {
    const result = await read(t, { note: NOTE }, { env: ON, google });
    assert.equal(result.status, status);
    assert.match(result.body.error, message);
    assert.equal(result.body.needsKey, undefined);
    assert.doesNotMatch(JSON.stringify(result.body), /Testa|private/);
    assert.equal(result.calls.openai.length, 0);
  }
  for (const missing of ["RCM_CLOUD_API_URL", "CREWHQ_CLOUD_TOKEN_SECRET"]) {
    const result = await read(t, { note: NOTE }, { env: { ...ON, [missing]: null } });
    assert.equal(result.status, 503);
    assert.match(result.body.error, /isn't set up/);
    assert.deepEqual([result.calls.google.length, result.calls.openai.length], [0, 0]);
  }
});

test("signed-out staff, empty notes and broken requests stop before either reader", async (t) => {
  for (const env of [ON, {}]) {
    for (const [body, options, status] of [[{ note: NOTE }, { signedIn: false }, 401], [{ note: "  \n" }, {}, 400], [{}, {}, 400], ["{", {}, 400]]) {
      const result = await read(t, body, { env, ...options });
      assert.equal(result.status, status);
      assert.deepEqual([result.calls.google.length, result.calls.openai.length], [0, 0]);
    }
  }
});
