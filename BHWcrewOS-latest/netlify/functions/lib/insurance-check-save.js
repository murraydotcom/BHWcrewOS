// lib/insurance-check-save.js — keeps a finished check, with its PDF, in the
// patient's insurance history. Used by insurance-check.js and stedi.js.
const { cloudRequest } = require("./cloud-patients");
const { saveable } = require("./coverage-check");

const SAVE_TIMEOUT_MS = 10000;

// The answer was paid for, so a failed save never hides it.
async function saveCheck(record, result, session) {
  const why = saveable(result);
  if (why) return { check: null, note: why };
  let timer;
  try {
    const saved = await Promise.race([
      cloudRequest("/v1/insurance-checks", { actor: session, method: "POST", body: record }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), SAVE_TIMEOUT_MS); }),
    ]);
    return { check: saved.check, note: "" };
  } catch (error) {
    console.log(`[insurance-check] not-saved status=${error.status || 0}`);
    // The Cloud API answers this until its version with saved checks is running.
    if (error.status === 404 && error.message === "not found") return { check: null, note: "Saving isn't turned on yet, so please write this result in the patient's chart." };
    return { check: null, note: error.status === 409 ? error.message : "Shown here, but not saved to the patient's record. Tell Amaris if this keeps happening." };
  } finally { clearTimeout(timer); }
}

module.exports = { saveCheck };
