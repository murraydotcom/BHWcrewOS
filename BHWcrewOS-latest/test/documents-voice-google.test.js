const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const https = require("node:https");
const { EventEmitter } = require("node:events");
const path = require("node:path");
const test = require("node:test");
const { sign } = require("../netlify/functions/_lib");
const { handler: draftDocument } = require("../netlify/functions/doc-draft");
const { handler: transcribe } = require("../netlify/functions/bhw-capture-transcribe");

// Every name, date and detail here is made up.
const PATIENT = { bhwPatientId: "BHW0000", name: "Testa Sample", dob: "1980-04-12", allergies: "Penicillin", meds: "Lisinopril 10 mg", payer: "Synthetic Plan", member: "TEST123", phone: "555-0100", status: "active" };
const ENV = { SESSION_SECRET: "synthetic-session", RCM_CLOUD_API_URL: "https://cloud.example/", CREWHQ_CLOUD_TOKEN_SECRET: "synthetic-cloud", OPENAI_API_KEY: "synthetic-openai" };
const TOOLS = {
  draft: {
    handler: draftDocument, setting: "USE_GOOGLE_DOC_DRAFT", path: "/v1/documents/draft", good: { rawText: "From Google" },
    openai: { choices: [{ message: { content: "From OpenAI" } }] },
    event: (body = {}) => ({ body: JSON.stringify({ docType: "patient_letter", request: "A letter about a blood pressure plan.", patient: PATIENT, ...body }) }),
  },
  voice: {
    handler: transcribe, setting: "USE_GOOGLE_VOICE_NOTES", path: "/v1/voice-notes/transcribe", good: { transcript: "From Google" }, openai: { text: "From OpenAI" },
    event: ({ audio = "synthetic audio", ...headers } = {}) => ({ headers: { "content-type": "audio/mp4", "x-bhw-capture-non-phi": "true", ...headers }, body: Buffer.from(audio).toString("base64"), isBase64Encoded: true }),
  },
};

// Runs one request with both AI services replaced, and reports which one was used.
async function run(t, name, { setting, input, env = {}, google, access = "Staff", signedIn = true } = {}) {
  const tool = TOOLS[name];
  const values = { ...ENV, [tool.setting]: setting, ...env };
  const saved = Object.keys(values).map((key) => [key, process.env[key]]);
  const apply = (entries) => { for (const [key, value] of entries) value === undefined ? delete process.env[key] : process.env[key] = value; };
  const calls = { google: [], openai: [] };
  const fetchMock = t.mock.method(globalThis, "fetch", async (url, { headers, body }) => {
    assert.equal(url, `https://cloud.example${tool.path}`);
    calls.google.push({ body: JSON.parse(body), claims: JSON.parse(Buffer.from(headers.Authorization.slice(7).split(".")[0], "base64url")) });
    return google ? google() : Response.json({ ok: true, ...tool.good });
  });
  const openaiMock = t.mock.method(https, "request", (options, onResponse) => {
    const request = Object.assign(new EventEmitter(), { setTimeout() {}, write(data) { calls.openai.push(String(data)); } });
    request.end = (data) => {
      if (data) calls.openai.push(String(data));
      const response = Object.assign(new EventEmitter(), { statusCode: 200 });
      onResponse(response);
      response.emit("data", Buffer.from(JSON.stringify(tool.openai)));
      response.emit("end");
    };
    return request;
  });
  try {
    apply(Object.entries(values));
    const event = tool.event(input);
    const authorization = signedIn ? `Bearer ${sign({ staffId: "synthetic-staff", role: "MA", access, exp: Date.now() + 60_000 })}` : "";
    const response = await tool.handler({ httpMethod: "POST", ...event, headers: { ...event.headers, authorization } });
    const body = JSON.parse(response.body);
    return { status: response.statusCode, body, text: body.rawText ?? body.transcript, calls, used: [calls.google.length, calls.openai.length] };
  } finally {
    fetchMock.mock.restore(); openaiMock.mock.restore(); apply(saved);
  }
}

test("with the switch missing or off, OpenAI drafts and transcribes as before", async (t) => {
  for (const name of ["draft", "voice"]) {
    for (const setting of [undefined, "", "false"]) {
      const { status, text, used } = await run(t, name, { setting, access: "Admin" });
      assert.deepEqual([status, text, used], [200, "From OpenAI", [0, 1]]);
    }
    assert.equal((await run(t, name, { env: { OPENAI_API_KEY: undefined } })).status, 503);
  }
});

test("with the switch on, Google gets only what a draft needs, under the staff member's name", async (t) => {
  const letter = await run(t, "draft", { setting: "true", env: { OPENAI_API_KEY: undefined } });
  assert.deepEqual([letter.status, letter.text, letter.used], [200, "From Google", [1, 0]]);
  const [{ body, claims }] = letter.calls.google;
  assert.deepEqual([claims.iss, claims.staffId], ["bhw-crewhq", "synthetic-staff"]);
  const { age, ...patient } = body.patient;
  assert.match(age, /^\d\d years$/);
  assert.deepEqual(patient, { name: PATIENT.name, allergies: PATIENT.allergies, medications: PATIENT.meds });
  const handout = await run(t, "draft", { setting: "true", input: { docType: "patient_education" } });
  assert.doesNotMatch(JSON.stringify(handout.calls.google[0].body), /Testa|1980|Synthetic Plan|TEST123|555-0100/);
  const noPatient = await run(t, "draft", { setting: "true", input: { patient: undefined } });
  assert.deepEqual([noPatient.status, noPatient.calls.google[0].body.patient], [200, null]);
});

test("with the switch on, the whole recording goes to Google", async (t) => {
  const audio = "x".repeat(4 * 1024 * 1024);
  const { status, text, used, calls } = await run(t, "voice", { setting: "true", input: { audio }, env: { OPENAI_API_KEY: undefined } });
  assert.deepEqual([status, text, used], [200, "From Google", [1, 0]]);
  assert.deepEqual([calls.google[0].body.mimeType, Buffer.from(calls.google[0].body.audioBase64, "base64").length], ["audio/mp4", audio.length]);
});

test("test mode uses Google for BHW0000 documents and administrators' recordings only", async (t) => {
  for (const [input, used] of [
    [{}, [1, 0]], [{ patient: { ...PATIENT, bhwPatientId: "BHW0001" } }, [0, 1]], [{ patient: { ...PATIENT, bhwPatientId: "BHW0001" }, request: "Like BHW0000." }, [0, 1]],
    [{ patient: undefined, request: "A handout to test BHW0000." }, [1, 0]], [{ patient: undefined }, [0, 1]],
  ]) assert.deepEqual((await run(t, "draft", { setting: "test", input })).used, used, JSON.stringify(input));
  assert.deepEqual((await run(t, "voice", { setting: "test", access: "Admin" })).used, [1, 0]);
  assert.deepEqual((await run(t, "voice", { setting: "test" })).used, [0, 1]);
});

test("when Google fails, staff see an error and nothing goes to OpenAI", async (t) => {
  for (const name of ["draft", "voice"]) {
    for (const [options, status] of [
      [{ google: () => { throw new Error("Testa Sample"); } }, 502], [{ google: () => { throw new DOMException("late", "TimeoutError"); } }, 504],
      [{ google: () => Response.json({ error: "The AI reader is busy." }, { status: 429 }) }, 429], [{ google: () => Response.json({ error: "authentication required" }, { status: 401 }) }, 502],
      [{ env: { RCM_CLOUD_API_URL: undefined } }, 503], [{ env: { CREWHQ_CLOUD_TOKEN_SECRET: undefined } }, 503], [{ google: () => Response.json({ ok: true }) }, name === "draft" ? 502 : 422],
    ]) {
      const result = await run(t, name, { setting: "true", ...options });
      assert.deepEqual([result.status, result.calls.openai.length], [status, 0]);
      assert.ok(result.body.error && !/Testa/.test(result.body.error));
    }
  }
});

test("both tools need a signed-in staff member, and the pages send the session", async (t) => {
  for (const name of ["draft", "voice"]) {
    for (const setting of [undefined, "true"]) {
      const { status, used } = await run(t, name, { setting, signedIn: false });
      assert.deepEqual([status, used], [401, [0, 0]]);
    }
  }
  const page = (file) => readFileSync(path.join(__dirname, "..", file), "utf8");
  assert.doesNotMatch(page("bhw-documents.html"), /DASH_KEY|[?&]key=/);
  assert.match(page("bhw-documents.html"), /Authorization:`Bearer \$\{crewToken\(\)\}`/);
  assert.match(page("bhw-capture.js"), /"X-BHW-Capture-Non-PHI": "true", Authorization: "Bearer " \+ crewToken\(\)/);
});
