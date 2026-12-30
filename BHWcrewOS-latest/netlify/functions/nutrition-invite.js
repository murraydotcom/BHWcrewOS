// POST /.netlify/functions/nutrition-invite
// Staff-only (CrewOS session). Creates, revokes and reads nutrition
// questionnaire invites, and sends the no-PHI Paubox notice from the server so
// the Paubox key stays out of the browser. See lib/nutrition-invite.js.
//
// Body: { action: "create", patientId, recipient, hours, send }
//       (a real BHW#### patient: no recipient; the server uses the Patient
//        Registry address, and a send needs confirmRecipient from the preview)
//       { action: "revoke", token, patientId }
//       { action: "status", token }
//       { action: "check",  token }  <- mybhw.com server only, with
//                                       x-bhw-invite-check: NUTRITION_INVITE_CHECK_SECRET
const crypto = require("crypto");
const { getSession, json } = require("./_lib");
const invites = require("./lib/nutrition-invite");

const STORE_NAME = "nutrition-invites";

function defaultStore() {
  const { getStore } = require("@netlify/blobs");
  const siteID = process.env.BLOBS_SITE_ID || process.env.NETLIFY_SITE_ID || process.env.SITE_ID;
  const token = process.env.BLOBS_TOKEN || process.env.NETLIFY_BLOBS_TOKEN || process.env.NETLIFY_API_TOKEN || process.env.NETLIFY_AUTH_TOKEN;
  if (siteID && token) return getStore({ name: STORE_NAME, siteID, token });
  return getStore(STORE_NAME);
}

function secretMatches(given, expected) {
  if (!expected || !given) return false;
  const a = Buffer.from(String(given));
  const b = Buffer.from(String(expected));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Classic (event, context) functions get their Blobs access from the request
// itself, so it has to be connected before getStore() will work.
function connectBlobs(event) {
  try {
    const { connectLambda } = require("@netlify/blobs");
    if (event && event.blobs) connectLambda(event);
  } catch { /* falls through to explicit siteID/token config */ }
}

function registryUrl(env) {
  const raw = env.NUTRITION_INVITE_REGISTRY_URL || (env.URL ? `${String(env.URL).replace(/\/$/, "")}/.netlify/functions/patient-registry` : "");
  try {
    const url = new URL(raw);
    return url.protocol === "https:" ? url.toString() : "";
  } catch {
    return "";
  }
}

// Reads one patient and their mybhw.com access through this site's Patient
// Registry function, as the signed-in staff member, so the address on file is
// what gets used.
function registryLookup({ env, fetchImpl, authorization }) {
  const url = registryUrl(env);
  if (!url || !authorization) return null;
  async function ask(body) {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { Authorization: authorization, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new invites.InviteError(response.status === 401 ? 401 : 502, response.status === 401 ? "Sign in to CrewOS again." : "The Patient Registry didn't answer, so nothing was sent.");
    return data;
  }
  return async (patientId) => {
    const list = await ask({ action: "list" });
    const patient = (Array.isArray(list.patients) ? list.patients : []).find((item) => String(item.bhwPatientId || "").toUpperCase() === patientId);
    if (!patient) return null;
    const portal = await ask({ action: "portal-access", bhwPatientId: patientId });
    return { patient, access: portal.access || portal || {} };
  };
}

// Saves a patient's mybhw.com access through the same Patient Registry function,
// as the signed-in staff member, so the operations service's own checks apply.
function registryAccessSaver({ env, fetchImpl, authorization }) {
  const url = registryUrl(env);
  if (!url || !authorization) return null;
  return async (patientId, access) => {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { Authorization: authorization, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "save-portal-access", bhwPatientId: patientId, access }),
      signal: AbortSignal.timeout(8000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(String(data.error || "")), { status: response.status });
    return data;
  };
}

function makeHandler({ storeFactory = defaultStore, fetchImpl = (...args) => fetch(...args), env = process.env, connect = connectBlobs } = {}) {
  return async (event) => {
    if (event.httpMethod !== "POST") return json(405, { error: "Use POST." });
    let input;
    try { input = JSON.parse(event.body || "{}"); } catch { return json(400, { error: "Body must be JSON." }); }
    const action = String(input.action || "");

    if (action === "check") {
      const expected = env.NUTRITION_INVITE_CHECK_SECRET;
      if (!expected) return json(503, { error: "Invite checks aren't switched on yet." });
      const given = event.headers?.["x-bhw-invite-check"] || event.headers?.["X-Bhw-Invite-Check"];
      if (!secretMatches(given, expected)) return json(401, { error: "Not allowed." });
    }

    const session = action === "check" ? null : getSession(event);
    if (action !== "check" && !session) return json(401, { error: "Sign in to CrewOS first." });

    let store;
    try { connect(event); store = storeFactory(); } catch {
      return json(503, { error: "Invite storage isn't available, so no link was made." });
    }

    try {
      if (action === "create") {
        const authorization = event.headers?.authorization || event.headers?.Authorization || "";
        const lookupPatient = registryLookup({ env, fetchImpl, authorization });
        const saveAccess = registryAccessSaver({ env, fetchImpl, authorization });
        return json(200, await invites.createInvite({ session, input, env, store, fetchImpl, lookupPatient, saveAccess }));
      }
      if (action === "revoke") return json(200, await invites.revokeInvite({ session, input, store }));
      if (action === "status") return json(200, await invites.inviteStatus({ input, store }));
      if (action === "check") return json(200, await invites.checkInvite({ input, store }));
      return json(400, { error: "Unknown action." });
    } catch (error) {
      if (error instanceof invites.InviteError) return json(error.statusCode, { error: error.message, ...(error.fix ? { fix: error.fix } : {}) });
      console.error("nutrition-invite failed", error && error.message);
      return json(500, { error: "The invite couldn't be completed." });
    }
  };
}

exports.handler = makeHandler();
exports.makeHandler = makeHandler;
