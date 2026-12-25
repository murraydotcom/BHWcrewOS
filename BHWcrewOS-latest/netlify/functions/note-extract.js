// netlify/functions/note-extract.js — Phase 2 AI prefill for the Paperwork
// Studio. Sends a pasted note to the AI reader and returns structured fields
// the front-end uses to prefill the paperwork form.
//
//   POST { note }            → { fields:{…}, icds:[{code,label}] }
//   POST { note, formType }  → also { formType, qa, needsInput } (Google only)
//
// USE_GOOGLE_PAPERWORK_EXTRACT (Netlify env) picks the reader:
//   true           → Google, through the RCM Cloud API (/v1/paperwork/extract)
//   test           → Google for notes that mention BHW0000, OpenAI for the rest
//   anything else  → OpenAI
// When Google is picked and fails, staff see the error. The note never falls
// back to OpenAI. Google needs RCM_CLOUD_API_URL and CREWHQ_CLOUD_TOKEN_SECRET.
//
// PHI handling: the note is held only in memory for the request and is NEVER
// logged. It travels browser → this function → the AI reader. Real-patient use
// of the OpenAI path requires a BAA covering the OpenAI *API* (not just the
// ChatGPT app) with zero data retention, and a Netlify BAA for the compute layer.
//
// OpenAI config (Netlify env): OPENAI_API_KEY (required for that path),
// OPENAI_MODEL (optional, default "gpt-4o-mini").

const https = require("https");
const { getSession, json } = require("./_lib");
const { cloudRequest } = require("./lib/cloud-patients");

function openai(path, payload, apiKey) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(payload);
    const req = https.request({
      hostname: "api.openai.com",
      path,
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(data),
      },
    }, (res) => {
      let out = "";
      res.on("data", (c) => (out += c));
      res.on("end", () => {
        let parsed; try { parsed = JSON.parse(out || "{}"); } catch { parsed = { raw: out }; }
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, data: parsed });
      });
    });
    req.on("error", reject);
    req.write(data);
    req.end();
  });
}

const SYSTEM = `You extract structured data from a clinical note or medical-records request so a staff member can pre-fill a paperwork form. Rules:
- Only include information explicitly present in the text. Never invent or infer values that are not stated.
- Output ONLY a JSON object with these exact keys:
  patient (full name), dob (YYYY-MM-DD), mrn (chart/record number), insurer, memberId,
  dateFrom (YYYY-MM-DD, earliest date of the requested/records span), dateTo (YYYY-MM-DD, latest),
  medication (drug/service requested, if any), triedFailed (prior/failed therapies, if any),
  limitations (functional limitations, if any),
  icd10 (array of objects: {"code": "<ICD-10 code>", "label": "<short description as written>"}).
- Use "" for any string not found and [] for icd10 when none are found.
- Normalize all dates to YYYY-MM-DD. Keep ICD-10 codes in standard format (e.g. E11.9).`;

function usesGoogle(note) {
  const setting = String(process.env.USE_GOOGLE_PAPERWORK_EXTRACT || "").trim().toLowerCase();
  return setting === "true" || (setting === "test" && /\bBHW0000\b/i.test(note));
}

async function readWithGoogle(note, formType, session) {
  if (!String(process.env.RCM_CLOUD_API_URL || "").trim() || !process.env.CREWHQ_CLOUD_TOKEN_SECRET) {
    return json(503, { error: "The Google AI reader isn't set up yet. Local scan still works." });
  }
  try {
    const data = await cloudRequest("/v1/paperwork/extract", {
      actor: session,
      method: "POST",
      body: { note, ...(formType ? { formType } : {}) },
      signal: AbortSignal.timeout(55000), // Netlify stops this function at 60 seconds.
    });
    const { fields, icds, qa, needsInput } = data;
    if (!fields || !Array.isArray(icds)) return json(502, { error: "The Google AI reader sent back an unreadable answer. Try again." });
    return json(200, { fields, icds, ...(formType ? { formType, qa, needsInput } : {}) });
  } catch (err) {
    if (err?.name === "TimeoutError") return json(504, { error: "The AI reading took too long. Try again, or paste a shorter part of the record." });
    // A 401 or 403 here is about the server connection, not the staff sign-in.
    if ([400, 413, 422, 429, 502, 503, 504].includes(err?.status) && err.details?.error) return json(err.status, { error: err.details.error });
    return json(502, { error: "The Google AI reader is unavailable. Try again later. Local scan still works." });
  }
}

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { error: "POST only" });
  const session = getSession(event);
  if (!session) return json(401, { error: "Signed out — sign in to crewOS again." });

  let body;
  try { body = JSON.parse(event.body || "{}"); } catch { return json(400, { error: "Bad JSON" }); }
  const fullNote = String(body?.note || "").trim();
  if (usesGoogle(fullNote)) {
    if (!fullNote) return json(400, { error: "Paste a note first." });
    return readWithGoogle(fullNote, body.formType, session);
  }

  const apiKey = (process.env.OPENAI_API_KEY || "").trim();
  if (!apiKey) return json(503, { needsKey: true, error: "AI prefill isn't configured yet — set OPENAI_API_KEY in Netlify (under a BAA that covers the API). The local scan still works." });
  const note = String(body.note || "").slice(0, 12000).trim(); // bound token usage
  if (!note) return json(400, { error: "Paste a note first." });

  try {
    const res = await openai("/v1/chat/completions", {
      model: process.env.OPENAI_MODEL || "gpt-4o-mini",
      temperature: 0,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: SYSTEM },
        { role: "user", content: note },
      ],
    }, apiKey);

    if (!res.ok) {
      // Do not echo the note or full payload back.
      const msg = res.data?.error?.message || `OpenAI error ${res.status}`;
      return json(502, { error: `AI prefill failed: ${msg}` });
    }

    let parsed = {};
    try { parsed = JSON.parse(res.data.choices?.[0]?.message?.content || "{}"); } catch { parsed = {}; }

    const fields = {};
    for (const k of ["patient", "dob", "mrn", "insurer", "memberId", "dateFrom", "dateTo", "medication", "triedFailed", "limitations"]) {
      if (parsed[k]) fields[k] = String(parsed[k]).trim();
    }
    const icds = Array.isArray(parsed.icd10)
      ? parsed.icd10
          .filter((x) => x && x.code)
          .map((x) => ({ code: String(x.code).toUpperCase().trim(), label: String(x.label || "").trim() }))
      : [];

    return json(200, { fields, icds });
  } catch (err) {
    return json(500, { error: String(err.message || err) });
  }
};
