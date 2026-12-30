import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { createPreviewAuth, googleIapVerifier } from './auth.mjs';
import { createPreviewHandler } from './app.mjs';

if (process.env.SYNTHETIC_ONLY !== 'true') throw new Error('This candidate requires SYNTHETIC_ONLY=true');
if (!/^[a-f0-9]{40}$/.test(process.env.SOURCE_SHA || '')) throw new Error('An exact SOURCE_SHA is required');
const authenticate = createPreviewAuth({
  audience: process.env.PREVIEW_IAP_AUDIENCE,
  reviewers: (process.env.PREVIEW_REVIEWER_EMAILS || '').split(','),
  verifyAssertion: await googleIapVerifier(),
});
const server = createServer(createPreviewHandler({
  authenticate,
  root: fileURLToPath(new URL('../../', import.meta.url)),
  sourceSha: process.env.SOURCE_SHA || 'unverified',
  revision: process.env.K_REVISION || 'local',
}));
server.listen(Number(process.env.PORT || 8080), '0.0.0.0');
process.on('SIGTERM', () => server.close());
