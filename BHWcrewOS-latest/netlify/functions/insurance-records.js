// netlify/functions/insurance-records.js: a patient's saved insurance checks.
//
// POST (signed-in CrewHQ staff only; nothing here contacts an insurer)
//   { action:"list", patientId }           saved checks, newest first
//   { action:"waiting" }                   checks that wait for a person, all patients
//   { action:"pdf", checkId }              one check's PDF as base64
//   { action:"details", checkId }          what each insurer returned, in plain words
//   { action:"decide", checkId, answer }   "apply" puts the plans on the patient's
//                                          file; "keep" leaves the file as it is
// The records live beside the Patient Registry in the RCM Cloud API, which applies
// the rules on who may confirm and when. It also decides who reads hospice and
// inpatient psychiatric details (providers only), from the signed staff title.

const { getSession, json } = require("./_lib");
const { cloudRequest } = require("./lib/cloud-patients");

const CHECK_ID = /^[a-f0-9-]{36}$/;

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { error: "POST only" });
  const session = getSession(event);
  if (!session) return json(401, { error: "Sign in first" });
  let body;
  try { body = JSON.parse(event.body || "{}"); } catch { return json(400, { error: "Bad JSON" }); }
  try {
    if (body.action === "list") {
      const id = String(body.patientId || "").trim().toUpperCase();
      if (!/^(?:BHW\d{4}|TMP-\d{8}-\d{4})$/.test(id) || id === "BHW0000") return json(400, { error: "Choose a patient first." });
      const { checks, otherIdentity, bhwPatientId } = await cloudRequest(`/v1/insurance-checks?bhwPatientId=${id}`, { actor: session });
      return json(200, { patientId: bhwPatientId, checks, otherIdentity });
    }
    if (body.action === "waiting") {
      try {
        const { waiting, more } = await cloudRequest("/v1/insurance-checks?waiting=1", { actor: session });
        return json(200, { waiting: Array.isArray(waiting) ? waiting : null, more: Number(more) || 0 });
      } catch (error) {
        // An earlier version of the Cloud API reads this as a missing patient number.
        if (error.status === 400 || error.status === 404) return json(200, { waiting: null, more: 0 });
        throw error;
      }
    }
    if (!CHECK_ID.test(String(body.checkId || ""))) return json(400, { error: "Choose a saved check." });
    if (body.action === "pdf") {
      const { name, base64 } = await cloudRequest(`/v1/insurance-checks/${body.checkId}/pdf`, { actor: session });
      return json(200, { name, base64 });
    }
    if (body.action === "details") {
      const { insurers, note } = await cloudRequest(`/v1/insurance-checks/${body.checkId}/details`, { actor: session });
      return json(200, { insurers, note });
    }
    if (body.action === "decide") {
      if (!["apply", "keep"].includes(body.answer)) return json(400, { error: "Choose to update the file or keep it." });
      const { check } = await cloudRequest(`/v1/insurance-checks/${body.checkId}/decision`, { actor: session, method: "POST", body: { action: body.answer } });
      return json(200, { check });
    }
    return json(400, { error: "Unknown action" });
  } catch (error) {
    // The Cloud API answers this until its version with saved checks is running.
    if (error.status === 404 && error.message === "not found") return json(503, { error: "Saving isn't turned on yet, so there are no past checks to show." });
    const known = error.status >= 400 && error.status < 500 && error.status !== 401;
    return json(known ? error.status : 502, { error: known ? error.message : "Saved checks aren't available right now. Try again in a few minutes." });
  }
};
