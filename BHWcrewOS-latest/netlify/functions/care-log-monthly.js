// Scheduled monthly care-log preparation.
//
// Monthly care-management rows only exist once "Run monthly import" is pressed
// on the Care Management Log. Nothing ran it for November 2026, so the month had
// no rows and staff had nowhere to save minutes or activities. This runs the same
// preparation automatically early on the 1st, 2nd and 3rd of each month (see the
// schedule in netlify.toml). It only creates rows that are missing; rows that
// already exist are never touched, so the retries on the 2nd and 3rd are safe.
//
// Netlify does not let a scheduled function be called by URL in production, and
// this handler also refuses any call that is not the scheduler's own.

const { json } = require("./_lib");
const { prepareMonth, practiceMonth, SCHEDULED_ACTOR } = require("./care-log-import");

function isSchedulerCall(event) {
  try {
    const body = JSON.parse(event?.body || "{}");
    return typeof body.next_run === "string" && body.next_run.length > 0;
  } catch {
    return false;
  }
}

async function handler(event, _context, deps = {}) {
  if (!isSchedulerCall(event)) return json(403, { error: "Only the monthly schedule runs this." });
  const month = practiceMonth(deps.now ? deps.now() : new Date());
  try {
    const summary = await prepareMonth({ actor: SCHEDULED_ACTOR, month, onlyMissing: true, deps });
    console.log(`care-log-monthly ${month}: created ${summary.created}, already there ${summary.skipped}`);
    return json(200, { ok: true, month, summary });
  } catch (error) {
    console.error(`care-log-monthly ${month} failed: ${error.message || error}`);
    return json(500, { error: String(error.message || error) });
  }
}

exports.handler = (event, context) => handler(event, context);
exports._test = { handler, isSchedulerCall };
