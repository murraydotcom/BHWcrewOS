// Relays the mybhw.com nutrition questionnaire to Health Core.
//
// Health Core runs on Cloud Run without public access, so mybhw.com (Netlify)
// can't call it directly. mybhw.com already reaches this operations service for
// patient sign-in, so it sends the questionnaire here and this service passes it
// on with its own Google identity. The relay is deliberately narrow:
//   - only GET and PUT on /v1/health-core-relay/patient-portal/{BHW####}/nutrition-intake
//   - the caller must present the Care Connect patient-identity secret in
//     X-BHW-Relay-Authorization (same secret and client id as sign-in matching)
//   - the patient's own Health Core token travels unchanged in Authorization,
//     and Health Core checks it as it does today
//   - off unless HEALTH_CORE_RELAY_URL is set (https only)
import { verifyPatientIdentityClient } from "./auth.mjs";
import { apiError } from "./schema.mjs";

export const HEALTH_CORE_RELAY_PATH = /^\/v1\/health-core-relay\/patient-portal\/(BHW\d{4})\/nutrition-intake$/;
const MAX_RELAY_BYTES = 900_000;
const METADATA_IDENTITY_URL = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity";

export function healthCoreRelayBase(value) {
  try {
    const url = new URL(String(value || ""));
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return "";
    return url.origin;
  } catch {
    return "";
  }
}

export async function googleIdentityToken(audience, fetchImpl = fetch) {
  const response = await fetchImpl(`${METADATA_IDENTITY_URL}?audience=${encodeURIComponent(audience)}&format=full`, {
    headers: { "Metadata-Flavor": "Google" },
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw apiError(502, "relay_identity_unavailable", "the relay could not get its service identity");
  const token = (await response.text()).trim();
  if (!token) throw apiError(502, "relay_identity_unavailable", "the relay could not get its service identity");
  return token;
}

export function createHealthCoreRelay({ environment = process.env, fetchImpl = fetch, identityToken = googleIdentityToken } = {}) {
  return async function relay(request, url) {
    const match = url.pathname.match(HEALTH_CORE_RELAY_PATH);
    if (!match) return null;
    if (!["GET", "PUT"].includes(request.method)) throw apiError(405, "method_not_allowed", "GET or PUT only");
    const base = healthCoreRelayBase(environment.HEALTH_CORE_RELAY_URL);
    if (!base) throw apiError(503, "health_core_relay_disabled", "the Health Core relay is not switched on");
    verifyPatientIdentityClient(
      request.headers.get("x-bhw-relay-authorization"),
      environment.CARE_CONNECT_PATIENT_IDENTITY_SECRET,
      request.headers.get("x-bhw-client-id"),
      environment.CARE_CONNECT_CLIENT_ID || "care-connect",
    );
    const patientToken = String(request.headers.get("authorization") || "");
    if (!/^Bearer\s+\S{20,5000}$/i.test(patientToken)) throw apiError(401, "patient_token_required", "a patient token is required");

    let body;
    if (request.method === "PUT") {
      const raw = await request.text();
      if (new TextEncoder().encode(raw).byteLength > MAX_RELAY_BYTES) throw apiError(413, "payload_too_large", "the questionnaire is too large");
      body = raw;
    }
    const target = `${base}/v1/patient-portal/${match[1]}/nutrition-intake`;
    const idToken = await identityToken(base, fetchImpl);
    let upstream;
    try {
      upstream = await fetchImpl(target, {
        method: request.method,
        headers: {
          Authorization: patientToken,
          "X-Serverless-Authorization": `Bearer ${idToken}`,
          Accept: "application/json",
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body } : {}),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      throw apiError(502, "health_core_unreachable", "Health Core could not be reached");
    }
    const text = await upstream.text();
    return new Response(text, {
      status: upstream.status,
      headers: {
        "Content-Type": upstream.headers.get("content-type") || "application/json; charset=utf-8",
        "Cache-Control": "no-store, private",
        "X-Content-Type-Options": "nosniff",
      },
    });
  };
}
