// Helpers for the port objects the API returns: { host, hostEnd, container, containerEnd, proto, bind }.
// bind is 'all' (every interface), 'local' (loopback only) or a specific host address.

const range = (a, b) => (a === b ? `${a}` : `${a}–${b}`);

export const hostLabel = (p) => range(p.host, p.hostEnd);
export const insideLabel = (p) => range(p.container, p.containerEnd);
export const sameInside = (p) => p.host === p.container && p.hostEnd === p.containerEnd;

export const bindLabel = (p) =>
  p.bind === 'all' ? 'All networks' : p.bind === 'local' ? 'This machine only' : `Only on ${p.bind}`;

const isLocalBrowser = () => ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);

/** Link to open the service, or null when a browser can't open it from here. */
export function portUrl(p) {
  if (p.proto !== 'tcp' || p.host !== p.hostEnd) return null;
  let host;
  if (p.bind === 'all') host = window.location.hostname;
  else if (p.bind === 'local') {
    if (!isLocalBrowser()) return null;
    host = window.location.hostname;
  } else host = p.bind.includes(':') ? `[${p.bind}]` : p.bind;
  const tls = [443, 8443].includes(p.host) || [443, 8443].includes(p.container);
  const scheme = tls ? 'https' : 'http';
  const defaultPort = tls ? 443 : 80;
  return `${scheme}://${host}${p.host === defaultPort ? '' : `:${p.host}`}/`;
}

export function portTitle(p, running = true) {
  const side = sameInside(p) ? `Port ${hostLabel(p)}` : `Host port ${hostLabel(p)} → container port ${insideLabel(p)}`;
  const where = { all: 'reachable from all networks', local: 'reachable only from the Docker host' }[p.bind]
    || `reachable only on ${p.bind}`;
  const state = running ? '' : ' Not in use while the container is stopped.';
  return `${side} (${p.proto}), ${where}.${state}`;
}

/** True when the search text is a port number (or "8080/udp") that falls inside one of these ports. */
export function portMatches(ports, query) {
  const m = /^:?(\d{1,5})(?:\/(tcp|udp|sctp))?$/.exec(query.trim());
  if (!m) return false;
  const n = Number(m[1]);
  return ports.some((p) => (!m[2] || p.proto === m[2])
    && ((n >= p.host && n <= p.hostEnd) || (n >= p.container && n <= p.containerEnd)));
}

/** Whether two bindings compete for the same host port. */
export const clash = (a, b) =>
  a.proto === b.proto && a.host <= b.hostEnd && b.host <= a.hostEnd
  && (a.bind === 'all' || b.bind === 'all' || a.bind === b.bind);
