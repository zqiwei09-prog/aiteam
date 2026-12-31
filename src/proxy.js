// For networks that let nothing out except through a proxy, as in many offices. iroh itself does not use proxies, so it
// is given addresses on this computer that pass its relay traffic on. The traffic stays encrypted from end to end.
import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';

const PATIENCE_MS = 15_000;

/** Reads what macOS says about its proxy ("PROXY 127.0.0.1:7897; DIRECT") or an address such as "http://127.0.0.1:7897". */
export function parseProxy(words) {
  const first = String(words ?? '').split(';')[0].trim();
  const m = /^(PROXY|HTTPS?|SOCKS[45]?)\s+(\[[^\]]+\]|[^\s:]+):(\d+)$/i.exec(first) ?? /^(https?|socks\w*):\/\/(?:[^@/]*@)?(\[[^\]]+\]|[^\s:/]+):(\d+)\/?$/i.exec(first);
  // Proxies that are spoken to over TLS, and the old SOCKS 4, are too rare to support.
  if (!m || /^https$/i.test(m[1]) || /^socks4/i.test(m[1])) return null;
  return { kind: /^socks/i.test(m[1]) ? 'socks' : 'http', host: m[2].replace(/^\[|\]$/g, ''), port: Number(m[3]) };
}
/** For the command line, where the proxy is told in variables. */
export const proxyFromEnv = (env = process.env) => parseProxy(env.HTTPS_PROXY ?? env.https_proxy ?? env.ALL_PROXY ?? env.all_proxy);

/** Opens a plain connection to host:port on the far side of the proxy. */
export function tunnel(proxy, host, port = 443) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(proxy.port, proxy.host);
    const fail = (err) => { socket.destroy(); reject(err instanceof Error ? err : new Error(err)); };
    const timer = setTimeout(() => fail('The proxy did not answer.'), PATIENCE_MS);
    let got = Buffer.alloc(0), step = 0;
    const done = (rest) => { clearTimeout(timer); socket.off('data', hear); socket.off('error', fail); socket.pause(); if (rest.length) socket.unshift(rest); resolve(socket); }; // paused, so nothing is lost before somebody listens
    function hear(bytes) {
      got = Buffer.concat([got, bytes]);
      if (proxy.kind === 'http') {
        const end = got.indexOf('\r\n\r\n');
        if (end < 0) { if (got.length > 16_384) fail('The proxy answered with something else.'); return; }
        if (!/^HTTP\/1\.[01] 200\b/.test(got.toString('latin1', 0, 32))) fail('The proxy refused.'); else done(got.subarray(end + 4));
        return;
      }
      if (step === 0 && got.length >= 2) {
        if (got[0] !== 5 || got[1] !== 0) { fail('The proxy refused.'); return; }
        got = got.subarray(2);
        step = 1;
        const name = Buffer.from(host);
        socket.write(Buffer.concat([Buffer.from([5, 1, 0, 3, name.length]), name, Buffer.from([port >> 8, port & 255])]));
      }
      if (step === 1 && got.length >= 5) {
        const size = { 1: 10, 3: 7 + got[4], 4: 22 }[got[3]] ?? 0;
        if (got[1] !== 0 || !size) fail('The proxy refused.'); else if (got.length >= size) done(got.subarray(size));
      }
    }
    socket.on('data', hear);
    socket.on('error', fail);
    socket.once('connect', () => socket.write(proxy.kind === 'http' ? `CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n\r\n` : Buffer.from([5, 1, 0])));
  });
}

/** One address on this computer for each relay. Returns the pairs of addresses and a way to close them again. */
export async function relaysThrough(proxy, relays) {
  const servers = [], urls = new Map();
  for (const url of relays) {
    const host = new URL(url).hostname.replace(/\.$/, '');
    const secure = async () => tls.connect({ socket: await tunnel(proxy, host), servername: host, ALPNProtocols: ['http/1.1'] });
    const server = http.createServer(async (req, res) => {
      try {
        const socket = await secure();
        socket.on('error', () => res.destroy());
        const out = http.request({ createConnection: () => socket, method: req.method, path: req.url, headers: { ...req.headers, host } }, (reply) => { res.writeHead(reply.statusCode, reply.headers); reply.pipe(res); });
        out.on('error', () => res.destroy());
        req.pipe(out);
      } catch { res.writeHead(502).end(); }
    });
    server.on('upgrade', async (req, socket, head) => {
      socket.on('error', () => {});
      try {
        const far = await secure();
        const lines = [`${req.method} ${req.url} HTTP/1.1`];
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
          const name = req.rawHeaders[i].toLowerCase();
          // From version 3 on, the greeting names the address that was dialed, and ours is not the relay's own.
          const value = name === 'host' ? host : name === 'sec-websocket-protocol' ? req.rawHeaders[i + 1].split(/, */).filter((p) => p !== 'iroh-relay-v3').join(', ') : req.rawHeaders[i + 1];
          lines.push(`${req.rawHeaders[i]}: ${value}`);
        }
        far.on('error', () => socket.destroy());
        far.on('close', () => socket.destroy());
        socket.on('close', () => far.destroy());
        far.write(`${lines.join('\r\n')}\r\n\r\n`);
        if (head.length) far.write(head);
        far.pipe(socket).pipe(far);
      } catch { socket.destroy(); }
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    server.unref();
    servers.push(server);
    urls.set(url, `http://127.0.0.1:${server.address().port}/`);
  }
  return { urls, close: () => { for (const s of servers) { s.close(); s.closeAllConnections(); } } };
}
