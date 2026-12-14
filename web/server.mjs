// @ts-check
/**
 * The demo server. Serves the built page at once (cold starts show the product in about a
 * second); the API (web/api.mjs, which loads the Stellar SDK and the attestation index) is
 * imported after the server is listening.
 */
import http from 'node:http';
import { createReadStream, existsSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';

const DIST = new URL('./dist/', import.meta.url).pathname;
const PORT = Number(process.env.PORT ?? 8080);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };

/** @type {Promise<typeof import('./api.mjs')> | null} */
let api = null;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  if (url.pathname.startsWith('/api/')) {
    try {
      return (await /** @type {Promise<typeof import('./api.mjs')>} */ (api)).handle(req, res, url);
    } catch (e) {
      res.writeHead(500, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: String(/** @type {any} */ (e)?.message ?? e).slice(0, 300) }));
    }
  }
  let p = normalize(join(DIST, decodeURIComponent(url.pathname)));
  if (!p.startsWith(DIST) || !existsSync(p) || p.endsWith('/')) p = join(DIST, 'index.html');
  res.writeHead(200, {
    'content-type': TYPES[/** @type {keyof typeof TYPES} */ (extname(p))] ?? 'application/octet-stream',
    'cache-control': p.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
  createReadStream(p).pipe(res);
});

server.listen(PORT, () => {
  console.log(`listening on ${PORT}`);
  api = import('./api.mjs');
  api.catch((e) => console.error('api failed to load', e));
});
