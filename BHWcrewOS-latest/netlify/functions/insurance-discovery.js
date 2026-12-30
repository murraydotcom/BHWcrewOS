// netlify/functions/insurance-discovery.js: today's insurance discovery search for a new
// person at Front Desk. Reading is free; only insurance-discovery-background.js starts one.
//
// POST { patientId }  (signed-in CrewHQ staff only)
//   → { status: none | searching | done | failed | unsure, plans: [...] }
const { getSession, json } = require("./_lib");
const { lookAtSearch, searchView } = require("./lib/insurance-discovery");
const { coveragesOnFile } = require("./insurance-check");
const { stediKey } = require("./stedi").internals;

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { error: "POST only" });
  const session = getSession(event);
  if (!session) return json(401, { error: "Sign in first" });
  let body;
  try { body = JSON.parse(event.body || "{}"); } catch { return json(400, { error: "Bad JSON" }); }
  if (!stediKey()) return json(503, { error: "Stedi isn't connected to CrewHQ. Tell Amaris." });
  try {
    const { patient, job } = await lookAtSearch(body, session, stediKey());
    return json(200, { patientId: patient.bhwPatientId, ...searchView(job, { onFile: coveragesOnFile(patient) }) });
  } catch (error) {
    // The Cloud API refuses Front Desk until its version with this search is running.
    if (error.status === 403 || (error.status === 404 && error.message === "not found")) return json(503, { error: "This turns on after the Google Cloud update.", off: true });
    return json(error.status || 502, { error: error.status ? error.message : "The search can't be read right now. Look again in a minute. Don't start another." });
  }
};
