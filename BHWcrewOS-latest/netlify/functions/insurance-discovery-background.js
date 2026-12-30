// netlify/functions/insurance-discovery-background.js: starts the one paid insurance
// discovery search for a new person. Stedi can take two minutes, longer than an ordinary
// function may run, so this one works in the background and keeps its answer in the
// Cloud API. The page reads it through insurance-discovery.js.
//
// POST { patientId, state, again? }  (signed-in CrewHQ staff only)
// It ends quietly even when something fails: Netlify runs a failed background function
// again, and a second run must never mean a second paid search.
const { getSession } = require("./_lib");
const { startSearch } = require("./lib/insurance-discovery");
const { stediKey } = require("./stedi").internals;

exports.handler = async (event) => {
  const session = event.httpMethod === "POST" && getSession(event);
  if (!session || !stediKey()) return { statusCode: 202 };
  try {
    const job = await startSearch(JSON.parse(event.body || "{}"), session, stediKey());
    console.log(`[insurance-discovery] ${job?.status || "none"}`);
  } catch (error) { console.log(`[insurance-discovery] not started status=${error.status || 0}`); }
  return { statusCode: 202 };
};
