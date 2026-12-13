import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export const ASSETS = Object.freeze({
  '/bhw-positive-ana.html': ['bhw-positive-ana.html', 'text/html; charset=utf-8'],
  '/assets/positive-ana-icap.js': ['assets/positive-ana-icap.js', 'text/javascript; charset=utf-8'],
  '/assets/positive-ana-differential.js': ['assets/positive-ana-differential.js', 'text/javascript; charset=utf-8'],
});
const UNMIGRATED_SCRIPTS = /<script\b[^>]*\bsrc=["']\/(?:crew-provider-gate\.js|staff-chat-launcher\.js|bhw-alert-center\.mjs)["'][^>]*>\s*<\/script>/gi;
const BANNER = '<aside role="status" style="padding:16px;background:#fff3cd;color:#332701;font:16px sans-serif">Cloud Run migration preview — fictional findings only. No real patient data. Clinical save, Registry access, patient messages, orders and prescriptions are disabled. This is not a clinical record.</aside>';

export function previewWorksheet(html) {
  return html.replace(UNMIGRATED_SCRIPTS, '').replace(/<body\b[^>]*>/i, match => match + BANNER);
}

export function createPreviewHandler({ authenticate, root, sourceSha = 'unverified', revision = 'local' }) {
  if (typeof authenticate !== 'function' || !root) throw new Error('Authentication and an asset root are required');
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    // Keep all clinical/API requests on this isolated origin; no live upstreams.
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    const json = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    try {
      const path = new URL(req.url, 'http://preview.invalid').pathname;
      if (path === '/health' && req.method === 'GET') return json(200, {
        ok: true, mode: 'synthetic-review-only', persistence: 'disabled', realPatients: false,
        patientMessaging: false, sourceSha, revision,
      });
      if (!await authenticate(req.headers)) return json(401, { ok: false, error: 'Authorized Google IAP reviewer sign-in required' });
      if (path === '/api/preview-session' && req.method === 'GET') return json(200, {
        ok: true, mode: 'synthetic-review-only', canSave: false, registryConnected: false,
      });
      // Never forward these requests to live Netlify/RCM/Operations/Health Core.
      if (path.startsWith('/.netlify/functions/') || path.startsWith('/api/')) {
        req.resume();
        return json(503, { ok: false, saved: false, error: 'Not connected in the review-only Cloud Run preview' });
      }
      if (!['GET', 'HEAD'].includes(req.method)) { req.resume(); return json(405, { ok: false, error: 'Read-only preview' }); }
      const asset = ASSETS[path === '/' ? '/bhw-positive-ana.html' : path];
      if (!asset) return json(404, { ok: false, error: 'Route not included in this migration slice' });
      let data = await readFile(resolve(root, asset[0]));
      if (asset[1].startsWith('text/html')) data = Buffer.from(previewWorksheet(data.toString('utf8')));
      res.writeHead(200, { 'Content-Type': asset[1] });
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch {
      // Do not echo URLs, user-supplied bodies, headers, identities or clinical text.
      if (!res.headersSent) json(500, { ok: false, error: 'Preview unavailable' });
      else res.end();
    }
  };
}
