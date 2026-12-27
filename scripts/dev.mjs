// Локальний запуск: сторінка і Worker на одній адресі. Спершу: API_URL=http://localhost:8080 npm run data
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { makeWorker } from '../worker/index.js';
import { viaFetch } from '../worker/via-fetch.js';
const worker = makeWorker(viaFetch);
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json', svg: 'image/svg+xml', webmanifest: 'application/manifest+json' };
const FILE = /^\/([a-z]+\/)?[a-z.-]+\.(html|js|css|json|svg|webmanifest)$/;
const port = +(process.env.PORT || 8080);
http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  if (url.pathname === '/eta') { const r = await worker.fetch(new Request(url)); res.writeHead(r.status, Object.fromEntries(r.headers)); return res.end(await r.text()); }
  const path = url.pathname === '/' ? '/index.html' : url.pathname, m = FILE.exec(path);
  try { if (!m) throw 0; const b = await readFile(new URL('../site' + path, import.meta.url)); res.writeHead(200, { 'content-type': TYPES[m[2]] }); res.end(b); }
  catch { res.writeHead(404); res.end(); }
}).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}`));
