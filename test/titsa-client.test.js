import test from 'node:test'; import assert from 'node:assert/strict';
import net from 'node:net'; import tls from 'node:tls'; import { Duplex } from 'node:stream';
import { execFileSync } from 'node:child_process'; import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'; import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { loadX509FromPem } from '@reclaimprotocol/tls';
import { getAll, parseResponse } from '../worker/titsa-client.js';

const dir = mkdtempSync(join(tmpdir(), 'tls-')), f = n => join(dir, n), ssl = (...a) => execFileSync('openssl', a, { stdio: 'pipe' });
const key = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes'];
ssl('req', '-x509', ...key, '-keyout', f('ca.key'), '-out', f('ca.pem'), '-days', '2', '-subj', '/CN=Test CA');
for (const h of ['good.test', 'evil.test']) {
  ssl('req', ...key, '-keyout', f(h + '.key'), '-out', f(h + '.csr'), '-subj', '/CN=' + h);
  writeFileSync(f('ext'), 'subjectAltName=DNS:' + h);
  ssl('x509', '-req', '-in', f(h + '.csr'), '-CA', f('ca.pem'), '-CAkey', f('ca.key'), '-CAcreateserial', '-days', '2', '-extfile', f('ext'), '-out', f(h + '.pem'));
}
const rootCAs = [loadX509FromPem(readFileSync(f('ca.pem'), 'utf8'))];
test.after(() => rmSync(dir, { recursive: true }));
async function serve(t, cert) {
  let hits = 0;
  const srv = tls.createServer({ cert: readFileSync(f(cert + '.pem')), key: readFileSync(f(cert + '.key')) }, s => { s.on('error', () => {}); s.on('data', d => { hits++; const p = d.toString().split(' ')[1]; s.write(p === '/chunk' ? 'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n3\r\nabc\r\n2\r\nde\r\n0\r\n\r\n' : 'HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok'); }); });
  srv.on('tlsClientError', () => {}); await new Promise(r => srv.listen(0, '127.0.0.1', r)); t.after(() => srv.close());
  return { hits: () => hits, open: () => new Promise((ok, no) => { const s = net.connect(srv.address().port, '127.0.0.1', () => ok(Duplex.toWeb(s))); s.on('error', no); t.after(() => s.destroy()); }) };
}
test('кілька запитів одним з’єднанням', async t => {
  const s = await serve(t, 'good.test');
  assert.deepEqual((await getAll(s.open, 'good.test', ['/a', '/chunk'], { rootCAs })).map(r => r.body), ['ok', 'abcde']);
});
test('невідомий центр сертифікації: відмова, запит не надсилається', async t => {
  const s = await serve(t, 'good.test'), r = await getAll(s.open, 'good.test', ['/a'], { timeout: 4000 });
  assert.ok(r[0].error, JSON.stringify(r)); assert.equal(s.hits(), 0);
});
test('сертифікат іншого сайту: відмова, запит не надсилається', async t => {
  const s = await serve(t, 'evil.test'), r = await getAll(s.open, 'good.test', ['/a'], { rootCAs, timeout: 4000 });
  assert.match(r[0].error, /not for host/); assert.equal(s.hits(), 0);
});
test('неповна відповідь чекає на продовження', () => {
  const b = s => new TextEncoder().encode(s);
  assert.equal(parseResponse(b('HTTP/1.1 200 OK\r\nContent-Le')), null); assert.equal(parseResponse(b('HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nab')), null);
});
