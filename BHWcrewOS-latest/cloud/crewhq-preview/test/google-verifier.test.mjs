import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { OAuth2Client } from 'google-auth-library';
import { createPreviewAuth, googleIapVerifier } from '../auth.mjs';

test('Google verifier accepts a signed fixture and rejects tampering and wrong audience', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const client = new OAuth2Client();
  // Certificates are injected for this OFFLINE test, not retrieved from Google.
  client.getIapPublicKeys = async () => ({ pubkeys: { fixture: publicKey.export({ type: 'spki', format: 'pem' }) } });
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: 'https://cloud.google.com/iap', sub: 'synthetic', email: 'reviewer@example.invalid', aud: 'exact-audience', iat: now, exp: now + 60 };
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const head = encode({ alg: 'RS256', kid: 'fixture' });
  const payload = encode(claims);
  const signature = sign('RSA-SHA256', Buffer.from(head + '.' + payload), privateKey).toString('base64url');
  const jwt = head + '.' + payload + '.' + signature;
  const verifyAssertion = await googleIapVerifier(client);
  const config = { audience: 'exact-audience', reviewers: [claims.email], verifyAssertion };
  const auth = createPreviewAuth(config);
  assert.equal((await auth({ 'x-goog-iap-jwt-assertion': jwt })).mode, 'synthetic-review-only');
  const tampered = head + '.' + encode({ ...claims, email: 'other@example.invalid' }) + '.' + signature;
  assert.equal(await auth({ 'x-goog-iap-jwt-assertion': tampered }), null);
  const wrongAudience = createPreviewAuth({ ...config, audience: 'other-audience' });
  assert.equal(await wrongAudience({ 'x-goog-iap-jwt-assertion': jwt }), null);
});
