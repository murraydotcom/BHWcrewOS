// Resolves an OpenAI API path (written as "/v1/...") against the configured base.
// When Netlify AI Gateway injects OPENAI_BASE_URL (it does so only when the project
// has not set its own OPENAI_API_KEY), requests go through the gateway; otherwise
// they go straight to api.openai.com, exactly as before.
function openaiUrl(v1Path) {
  const base = String(process.env.OPENAI_BASE_URL || "").trim().replace(/\/+$/, "");
  if (!base) return new URL(`https://api.openai.com${v1Path}`);
  const rest = v1Path.replace(/^\/v1(?=\/)/, "");
  return new URL(`${/\/v1$/.test(base) ? base : `${base}/v1`}${rest}`);
}

function httpsTarget(v1Path) {
  const url = openaiUrl(v1Path);
  return { hostname: url.hostname, port: url.port || undefined, path: `${url.pathname}${url.search}` };
}

module.exports = { openaiUrl, httpsTarget };
