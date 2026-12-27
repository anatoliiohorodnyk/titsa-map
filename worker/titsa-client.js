// HTTPS-клієнт для www.titsa.com поверх звичайного TCP.
// Сервер TITSA не надсилає проміжний сертифікат, і вбудований fetch у Workers відмовляється (помилка 526).
// Бібліотека дотягує цей сертифікат сама і перевіряє весь ланцюжок до кореневих сертифікатів Mozilla.
import { makeTLSClient, setCryptoImplementation } from '@reclaimprotocol/tls';
import { webcryptoCrypto } from '@reclaimprotocol/tls/webcrypto';
setCryptoImplementation(webcryptoCrypto);

const enc = new TextEncoder(), dec = new TextDecoder();
const concat = (a, b) => { const o = new Uint8Array(a.length + b.length); o.set(a); o.set(b, a.length); return o; };
const find = (b, from) => { for (let i = from; i + 1 < b.length; i++) if (b[i] === 13 && b[i + 1] === 10) return i; return -1; };

// Одна відповідь HTTP/1.1 з початку буфера, або null, якщо вона ще не вся. closed: сервер закрив з'єднання.
export function parseResponse(buf, closed = false) {
  let p = 0; const head = [];
  for (;;) { const e = find(buf, p); if (e < 0) return null; if (e === p) { p += 2; break; } head.push(dec.decode(buf.subarray(p, e))); p = e + 2; }
  const status = Number(head[0].split(' ')[1]), h = {};
  for (const l of head.slice(1)) { const i = l.indexOf(':'); h[l.slice(0, i).toLowerCase()] = l.slice(i + 1).trim(); }
  const close = /close/i.test(h.connection || '');
  if (/chunked/i.test(h['transfer-encoding'] || '')) {
    let body = new Uint8Array(0);
    for (;;) {
      const e = find(buf, p); if (e < 0) return null;
      const n = parseInt(dec.decode(buf.subarray(p, e)), 16); if (!Number.isFinite(n)) throw new Error('HTTP: зіпсована відповідь');
      if (buf.length < e + 2 + n + 2) return null;
      if (n === 0) return { status, body: dec.decode(body), used: e + 4, close };
      body = concat(body, buf.subarray(e + 2, e + 2 + n)); p = e + 2 + n + 2;
    }
  }
  if (h['content-length'] == null) return closed ? { status, body: dec.decode(buf.subarray(p)), used: buf.length, close: true } : null;
  const n = Number(h['content-length']);
  return buf.length < p + n ? null : { status, body: dec.decode(buf.subarray(p, p + n)), used: p + n, close };
}

// open(host) → {readable, writable}. Повертає масив {status, body} або {error} у порядку шляхів.
export async function getAll(open, host, paths, { timeout = 12_000, rootCAs } = {}) {
  const out = [], sock = await open(host), writer = sock.writable.getWriter(), reader = sock.readable.getReader();
  let buf = new Uint8Array(0), failure = null, closed = false, wake = () => {};
  const changed = () => new Promise(r => { wake = r; });
  let ready = false;
  const tls = makeTLSClient({
    host, rootCAs, verifyServerCertificate: true, applicationLayerProtocols: ['http/1.1'],
    logger: { info() {}, debug() {}, trace() {}, warn() {}, error() {} },
    namedCurves: ['SECP256R1', 'SECP384R1'],
    async write({ header, content }) { await writer.write(concat(header, content)); },
    onHandshake() { ready = true; wake(); },
    onApplicationData(d) { buf = concat(buf, d); wake(); },
    onTlsEnd(e) { closed = true; failure ||= e || null; wake(); },
  });
  const timer = setTimeout(() => { failure = new Error('час вийшов'); wake(); }, timeout);
  const pump = (async () => { for (;;) { const { value, done } = await reader.read(); if (done) break; await tls.handleReceivedBytes(value); } })()
    .catch(e => { failure ||= e; }).finally(() => { closed = true; wake(); });
  try {
    let w = changed(); await tls.startHandshake();
    while (!ready && !failure && !closed) { await w; w = changed(); }
    if (!ready) throw failure || new Error('TLS: з’єднання закрито');
    for (const path of paths) {
      w = changed();
      await tls.write(enc.encode(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nUser-Agent: titsa-map/0.1\r\nAccept: */*\r\nConnection: keep-alive\r\n\r\n`));
      let r;
      while (!(r = parseResponse(buf, closed))) { if (failure || closed) throw failure || new Error('з’єднання закрито'); await w; w = changed(); }
      buf = buf.slice(r.used); out.push({ status: r.status, body: r.body });
      if (r.close) break;
    }
  } catch (e) { failure ||= e; }
  finally { clearTimeout(timer); await reader.cancel().catch(() => {}); await writer.close().catch(() => {}); void pump; }
  while (out.length < paths.length) out.push({ error: failure?.message || 'з’єднання закрито' });
  return out;
}
