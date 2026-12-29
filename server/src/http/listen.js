import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

// With HTTPS on, one port answers both: a connection that starts with a TLS handshake (first byte
// 0x16) goes to the HTTPS server, anything else is plain HTTP. Plain HTTP from the container itself
// (the image's healthcheck, install.sh, the update helper, all through `docker exec`) is served as
// it is; from anywhere else it is sent to the same address over https://.

const HANDSHAKE = 0x16;
const FIRST_BYTE_MS = 10_000;
const HEADERS_MS = 30_000; // for a request's headers, and for the TLS handshake before them
const CHECK_MS = 5_000;
const HOST = /^[A-Za-z0-9.-]+(?::\d{1,5})?$|^\[[0-9A-Fa-f:.]+\](?::\d{1,5})?$/;

/** Whether a socket address is the container's own loopback. */
export const isLoopback = (address = '') => address === '::1' || /^(?:::ffff:)?127\./.test(address);

/** Where a plain-HTTP request is sent: the same host and path over https://, or null for a bad host. */
export function httpsLocation(host, url = '/') {
  if (!host || !HOST.test(host)) return null;
  const pathPart = typeof url === 'string' && url.startsWith('/') && !url.startsWith('//') ? url : '/';
  return `https://${host}${pathPart}`;
}

function redirectOrServe(app) {
  return (req, res) => {
    if (isLoopback(req.socket.remoteAddress)) return app(req, res);
    const to = httpsLocation(req.headers.host, req.url);
    if (!to) {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      return res.end('Captain is served over HTTPS.\n');
    }
    res.writeHead(308, { Location: to, 'Content-Type': 'text/plain' });
    return res.end(`Captain is served over HTTPS: ${to}\n`);
  };
}

/**
 * Starts Captain on port: plain HTTP, or with tls ({ key, cert }) HTTPS plus the redirect.
 * -> { server, setCertificate({ key, cert }) } once listening.
 */
export function listen({ app, port, tls = null, host, firstByteMs = FIRST_BYTE_MS, headersMs = HEADERS_MS, checkMs = CHECK_MS }) {
  const limits = { headersTimeout: headersMs, connectionsCheckingInterval: checkMs };
  return new Promise((resolve, reject) => {
    if (!tls) {
      const server = http.createServer(limits, app);
      server.once('error', reject);
      server.listen(port, host, () => resolve({ server, setCertificate: () => {} }));
      return;
    }
    const secure = https.createServer({ ...limits, handshakeTimeout: headersMs, key: tls.key, cert: tls.cert, minVersion: 'TLSv1.2' }, app);
    const plain = http.createServer(limits, redirectOrServe(app));
    // Node starts closing connections with an unfinished request when a server starts listening.
    // These two never do (they are handed their connections), so without this such a connection
    // would stay open for good, and enough of them would use Captain up.
    for (const s of [secure, plain]) s.emit('listening');
    const server = net.createServer((socket) => {
      const idle = () => socket.destroy();
      socket.setTimeout(firstByteMs, idle);
      socket.once('data', (chunk) => {
        socket.setTimeout(0);
        socket.removeListener('timeout', idle);
        socket.pause();
        socket.unshift(chunk);
        (chunk[0] === HANDSHAKE ? secure : plain).emit('connection', socket);
        process.nextTick(() => socket.resume());
      });
      socket.on('error', () => socket.destroy());
    });
    server.once('error', reject);
    server.listen(port, host, () => resolve({
      server,
      setCertificate: ({ key, cert }) => secure.setSecureContext({ key, cert, minVersion: 'TLSv1.2' }),
    }));
  });
}
