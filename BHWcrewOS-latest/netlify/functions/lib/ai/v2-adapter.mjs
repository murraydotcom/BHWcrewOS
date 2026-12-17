// Wraps an event-style handler ({ httpMethod, headers, body, ... } → { statusCode, headers, body })
// in a modern (v2) Netlify Function: Request in, Response out. The modern runtime is the
// one that receives Netlify AI Gateway credentials, so AI endpoints are exported this way.
const TEXT_TYPE = /^(text\/|application\/(json|x-www-form-urlencoded|xml|.*\+json))/i;

export function toV2(run) {
  return async (req, context) => {
    const url = new URL(req.url);
    const raw = Buffer.from(await req.arrayBuffer());
    const contentType = req.headers.get("content-type") || "";
    const isText = !raw.length || TEXT_TYPE.test(contentType);
    const event = {
      httpMethod: req.method,
      path: url.pathname,
      rawUrl: req.url,
      rawQuery: url.search.replace(/^\?/, ""),
      headers: Object.fromEntries(req.headers),
      queryStringParameters: Object.fromEntries(url.searchParams),
      body: isText ? raw.toString("utf8") : raw.toString("base64"),
      isBase64Encoded: !isText,
    };
    const result = (await run(event, context)) || {};
    const status = result.statusCode || 200;
    const body = status === 204 || status === 304 || req.method === "HEAD"
      ? null
      : result.isBase64Encoded ? Buffer.from(result.body || "", "base64") : (result.body ?? "");
    return new Response(body, { status, headers: result.headers || {} });
  };
}
