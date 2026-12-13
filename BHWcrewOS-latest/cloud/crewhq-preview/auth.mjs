// Only cryptographically verified IAP identities can open the isolated preview.
// An email header, CrewOS bearer token or Google domain is NOT authorization.
export function createPreviewAuth({ audience, reviewers = [], verifyAssertion, now = Date.now }) {
  const allowed = new Set(reviewers.map(email => email.trim().toLowerCase()).filter(Boolean));
  if (!audience || !allowed.size || [...allowed].some(email => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))) {
    throw new Error('An exact IAP audience and individual reviewer emails are required');
  }
  if (typeof verifyAssertion !== 'function') throw new Error('A signed IAP verifier is required');
  return async headers => {
    const assertion = headers['x-goog-iap-jwt-assertion'];
    if (typeof assertion !== 'string' || !assertion || assertion.length > 16384) return null;
    try {
      const claims = await verifyAssertion(assertion, audience);
      const seconds = Math.floor(now() / 1000);
      if (claims?.iss !== 'https://cloud.google.com/iap' || claims.aud !== audience
        || typeof claims.sub !== 'string' || !claims.sub
        || !Number.isFinite(claims.exp) || claims.exp <= seconds
        || !Number.isFinite(claims.iat) || claims.iat > seconds + 30
        || claims.exp <= claims.iat
        || typeof claims.email !== 'string' || !allowed.has(claims.email.toLowerCase())) return null;
      // Do not turn preview access into a clinician role or an RCM/Health Core token.
      return { subject: claims.sub, mode: 'synthetic-review-only' };
    } catch { return null; }
  };
}

export async function googleIapVerifier(client) {
  if (!client) {
    const { OAuth2Client } = await import('google-auth-library');
    client = new OAuth2Client();
  }
  return async (assertion, audience) => {
    const { pubkeys } = await client.getIapPublicKeys();
    const ticket = await client.verifySignedJwtWithCertsAsync(assertion, pubkeys, audience, ['https://cloud.google.com/iap']);
    return ticket.getPayload();
  };
}
