import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createPreviewAuth } from '../auth.mjs';
import { createPreviewHandler, previewWorksheet } from '../app.mjs';

const now = () => 1000000;
const claims = { iss: 'https://cloud.google.com/iap', aud: 'exact-audience', sub: 'synthetic-reviewer', email: 'reviewer@example.invalid', iat: 990, exp: 1100 };
const config = { audience: 'exact-audience', reviewers: ['reviewer@example.invalid'], now };
test('missing audience, empty reviewer list and missing verifier fail at startup', () => {
  for (const c of [{}, { ...config, reviewers: [] }, config]) assert.throws(() => createPreviewAuth(c));
});
test('unsigned identity headers and CrewOS bearer tokens never authenticate', async () => {
  let calls = 0;
  const auth = createPreviewAuth({ ...config, verifyAssertion: async () => { calls++; return claims; } });
  assert.equal(await auth({ 'x-goog-authenticated-user-email': claims.email, authorization: 'Bearer fabricated' }), null);
  assert.equal(calls, 0);
});
test('only verified, exact-audience, current and explicitly allowed IAP identity is accepted', async () => {
  const auth = createPreviewAuth({ ...config, verifyAssertion: async (jwt, audience) => {
    assert.equal(jwt, 'signed-fixture'); assert.equal(audience, config.audience); return claims;
  } });
  assert.deepEqual(await auth({ 'x-goog-iap-jwt-assertion': 'signed-fixture' }), { subject: claims.sub, mode: 'synthetic-review-only' });
});
test('wrong issuer/audience/email, expiry, future issuance and verifier rejection fail closed', async () => {
  for (const change of [{ iss: 'forged' }, { aud: 'other' }, { email: 'other@example.invalid' }, { exp: 1000 }, { iat: 1100 }, { sub: '' }]) {
    const auth = createPreviewAuth({ ...config, verifyAssertion: async () => ({ ...claims, ...change }) });
    assert.equal(await auth({ 'x-goog-iap-jwt-assertion': 'fixture' }), null);
  }
  const auth = createPreviewAuth({ ...config, verifyAssertion: async () => { throw Error('invalid signature'); } });
  assert.equal(await auth({ 'x-goog-iap-jwt-assertion': 'fixture' }), null);
});
test('preview removes unmigrated launchers, preserves original clinical engines and labels limitations', () => {
  const html = previewWorksheet('<body><script src="/crew-provider-gate.js"></script><script src="/staff-chat-launcher.js" defer></script><script type="module" src="/bhw-alert-center.mjs"></script><script src="/assets/positive-ana-differential.js"></script>');
  assert.doesNotMatch(html, /crew-provider-gate|staff-chat-launcher|bhw-alert-center/);
  assert.match(html, /positive-ana-differential/);
  assert.match(html, /No real patient data/);
});
test('HTTP boundary serves only approved assets and never invokes a clinical backend', async t => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const server = createServer(createPreviewHandler({ authenticate: async headers => headers['x-test-auth'] === 'fixture', root, sourceSha: 'test-sha' }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const health = await fetch(origin + '/health');
  assert.equal((await health.json()).persistence, 'disabled');
  assert.equal((await fetch(origin + '/')).status, 401);
  const headers = { 'x-test-auth': 'fixture' };
  const page = await fetch(origin + '/', { headers });
  assert.equal(page.status, 200); assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.match(page.headers.get('content-security-policy'), /connect-src 'self'/);
  assert.match(await page.text(), /Cloud Run migration preview/);
  assert.equal((await fetch(origin + '/assets/positive-ana-differential.js', { headers })).status, 200);
  for (const path of ['/netlify/functions/_lib.js', '/cloud/crewhq-preview/server.mjs', '/.env', '/provider/patient-registry.html', '/assets/../package.json']) {
    assert.equal((await fetch(origin + path, { headers })).status, 404, path);
  }
  for (const id of ['BHW0000', 'BHW9999']) {
    const response = await fetch(origin + '/.netlify/functions/positive-ana-record', { method: 'POST', headers, body: JSON.stringify({ bhwPatientId: id }) });
    assert.equal(response.status, 503); assert.equal((await response.json()).saved, false);
  }
  assert.equal((await fetch(origin + '/api/patient-message', { headers })).status, 503);
  assert.equal((await (await fetch(origin + '/api/preview-session', { headers })).json()).canSave, false);
});
