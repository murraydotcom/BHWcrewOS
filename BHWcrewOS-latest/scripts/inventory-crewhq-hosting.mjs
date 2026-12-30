// Source-only discovery: never reads environment values, credentials or records.
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, relative } from 'node:path';
const root = fileURLToPath(new URL('../', import.meta.url));
async function files(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  return (await Promise.all(entries.map(e => e.isDirectory() ? files(resolve(dir, e.name)) : resolve(dir, e.name)))).flat();
}
const functions = [];
for (const file of (await files(resolve(root, 'netlify/functions'))).filter(f => /\.(?:js|mjs)$/.test(f)).sort()) {
  const source = await readFile(file, 'utf8');
  if (!/exports\.handler\s*=|export\s+default|export\s+(?:const|async\s+function|function)\s+handler\b/.test(source)) continue;
  functions.push({
    file: relative(root, file),
    name: file.split('/').at(-1).replace(/\.(?:js|mjs)$/, ''),
    sessionHelper: /getSession\(/.test(source),
    cloudBridge: /cloudRequest\(|findCloudPatient\(/.test(source),
    netlifyStorage: /@netlify\/(?:blobs|database)/.test(source),
    // Direct references only. Shared helper dependencies must still be traced.
    environmentNames: [...new Set([...source.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)].map(m => m[1]))].sort(),
  });
}
const config = await readFile(resolve(root, 'netlify.toml'), 'utf8');
console.log(JSON.stringify({
  schema: 'bhw.crewhq-hosting-discovery.v1', sourceOnly: true,
  clinicalActivation: 'not-authorized', functionCount: functions.length, functions,
  schedules: [...config.matchAll(/schedule\s*=\s*"([^"]+)"/g)].map(m => m[1]),
  limits: 'Static source scan only: helper transitive dependencies, deployed settings, IAM, data inventories, webhooks and actual runtime routes require independent verification.',
}, null, 2));
