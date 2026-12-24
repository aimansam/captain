// Helpers for the port objects the API returns: { host, hostEnd, container, containerEnd, proto, bind }.
// bind is 'all' (every interface), 'local' (loopback only) or a specific host address.

const range = (a, b) => (a === b ? `${a}` : `${a}–${b}`);

export const hostLabel = (p) => range(p.host, p.hostEnd);
export const internalLabel = (i) => range(i.port, i.portEnd);
export const insideLabel = (p) => range(p.container, p.containerEnd);
/** A port label with its protocol when it isn't TCP: `8080`, `53/udp`. */
export const withProto = (label, proto) => (proto && proto !== 'tcp' ? `${label}/${proto}` : label);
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
  const side = sameInside(p)
    ? `Open port ${hostLabel(p)} (same internal port)`
    : `Open port ${hostLabel(p)} → internal port ${insideLabel(p)}`;
  const where = { all: 'reachable from all networks', local: 'reachable only from the Docker host' }[p.bind]
    || `reachable only on ${p.bind}`;
  const state = running ? '' : ' Not in use while the container is stopped.';
  return `${side} (${p.proto}), ${where}.${state}`;
}

export function internalTitle(i, ports = []) {
  const opened = ports.filter((p) => p.proto === i.proto && p.container <= i.portEnd && i.port <= p.containerEnd);
  const how = i.published
    ? `Open on the host as ${opened.map(hostLabel).join(', ') || 'a published port'}.`
    : 'Not open on the host: only other containers on the same Docker network can reach it.';
  return `Internal port ${internalLabel(i)} (${i.proto}), what the container listens on. ${how}`;
}

/** True when the search text is a port number (or "8080/udp") that falls inside one of these ports. */
export function portMatches(ports, query, internal = []) {
  const m = /^:?(\d{1,5})(?:\/(tcp|udp|sctp))?$/.exec(query.trim());
  if (!m) return false;
  const n = Number(m[1]);
  return ports.some((p) => (!m[2] || p.proto === m[2])
    && ((n >= p.host && n <= p.hostEnd) || (n >= p.container && n <= p.containerEnd)))
    || internal.some((i) => (!m[2] || i.proto === m[2]) && n >= i.port && n <= i.portEnd);
}

/** Whether two bindings compete for the same host port. */
export const clash = (a, b) =>
  a.proto === b.proto && a.host <= b.hostEnd && b.host <= a.hostEnd
  && (a.bind === 'all' || b.bind === 'all' || a.bind === b.bind);

/**
 * One entry per published port, sorted by port number, each with the other containers that want
 * the same host port (`clashes`).
 */
export function portEntries(containers = []) {
  const list = containers.flatMap((c) => (c.ports || []).map((p) => ({ c, p, running: c.state === 'running' })));
  for (const e of list) {
    e.clashes = list.filter((o) => o.c.id !== e.c.id && clash(e.p, o.p)).map((o) => o.c);
  }
  return list.sort((a, b) => a.p.host - b.p.host || a.p.proto.localeCompare(b.p.proto) || a.c.name.localeCompare(b.c.name));
}

/** How many distinct host ports more than one container wants. */
export const clashCount = (entries) =>
  new Set(entries.filter((e) => e.clashes.length).map((e) => `${e.p.proto}|${e.p.host}`)).size;
