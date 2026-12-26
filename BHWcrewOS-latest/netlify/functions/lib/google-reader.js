// Sends one AI request to Google through the RCM Cloud API. Shared by the CrewHQ
// tools that are moving off OpenAI. A failure comes back as an error
// for staff; the caller must not send the same record to OpenAI instead.
const { json } = require("../_lib");
const { cloudRequest } = require("./cloud-patients");

// Netlify env setting per tool: "true" = Google for everyone, "test" = Google
// for made-up BHW0000 records only, missing or anything else = OpenAI.
function googleIsOn(setting, isMadeUp) {
  const value = String(process.env[setting] || "").trim().toLowerCase();
  return value === "true" || (value === "test" && isMadeUp);
}

// Resolves to { data } or { failed: <response for the page> }.
async function askGoogle(path, { actor, body, reassurance = "", tooLong = "The AI reading took too long. Try again, or paste a shorter part of the record." }) {
  const failed = (status, message) => ({ failed: json(status, { error: `${message} ${reassurance}`.trim() }) });
  if (!String(process.env.RCM_CLOUD_API_URL || "").trim() || !process.env.CREWHQ_CLOUD_TOKEN_SECRET) {
    return failed(503, "The Google AI reader isn't set up yet.");
  }
  try {
    // Netlify stops these functions at 60 seconds.
    return { data: await cloudRequest(path, { actor, method: "POST", body, signal: AbortSignal.timeout(50000) }) };
  } catch (err) {
    if (err?.name === "TimeoutError") return failed(504, tooLong);
    // A 401 or 403 here is about the server connection, not the staff sign-in.
    if ([400, 413, 422, 429, 502, 503, 504].includes(err?.status) && err.details?.error) return failed(err.status, err.details.error);
    return failed(502, "The Google AI reader is unavailable. Try again later.");
  }
}

module.exports = { googleIsOn, askGoogle };
