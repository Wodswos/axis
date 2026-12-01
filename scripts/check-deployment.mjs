// Read-only smoke checks; also runnable through `docker exec -i ... node - URL`.
import assert from 'node:assert/strict';

const origin = new URL(process.argv[2] || 'http://127.0.0.1:30090');
async function get(path, type) {
  const url = new URL(path, origin);
  assert.equal(url.origin, origin.origin, 'Smoke checks must stay on the deployment origin');
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000), redirect: 'error' });
  assert.equal(response.status, 200, `${url.pathname}: HTTP ${response.status}`);
  assert.match(response.headers.get('content-type') || '', type, `${url.pathname}: unexpected content type`);
  return response;
}

assert.equal((await (await get('/healthz', /application\/json/)).json()).ok, true);
const html = await (await get('/', /text\/html/)).text();
assert.match(html, /id="root"/);
assert.match(html, /<title>Axis<\/title>/);
const manifest = await (await get('/manifest.webmanifest', /(?:application\/manifest\+json|application\/json)/)).json();
assert.equal(manifest.name, 'Axis');
assert.equal(manifest.short_name, 'Axis');
const worker = await (await get('/sw.js', /(?:javascript|ecmascript)/)).text();
assert.match(worker, /const VERSION = 'axis-v4-[a-f0-9]{12}'/);
const assets = [...html.matchAll(/(?:src|href)="([^"?#]+\.(?:js|css))(?:[?#][^"]*)?"/g)].map(match => match[1]);
assert(assets.some(asset => asset.endsWith('.js')), 'Missing entry JavaScript');
assert(assets.some(asset => asset.endsWith('.css')), 'Missing entry stylesheet');
for (const asset of new Set(assets)) {
  await get(asset, asset.endsWith('.js') ? /(?:javascript|ecmascript)/ : /text\/css/);
}
assert.match(await (await get('/api/guide.md', /text\/plain/)).text(), /Axis/);
const schema = await (await get('/api/openapi.json', /application\/json/)).json();
assert.match(schema.openapi, /^3\./);
assert.equal(schema.info.title, 'Axis Agent API');
const history = schema.paths?.['/api/agents/{id}/conversation']?.get;
assert(history?.parameters?.some(parameter => parameter.name === 'diagnosticsBefore' && parameter.in === 'query'),
  'Missing independent Agent diagnostic pagination; this build would hide conversation history behind logs');
await get('/api/docs', /text\/html/);
console.log(`Read-only deployment checks passed (${new Set(assets).size} entry assets).`);
