// Published ports, made readable. Pure functions: no Docker access.
//
// Docker lists a published port once per address family (0.0.0.0 and ::) and once per port of a range,
// so `25500-25600` arrives as 202 entries. This turns that into one entry per binding:
//   { host, hostEnd, container, containerEnd, proto, bind }
// where bind is 'all' (every interface), 'local' (loopback only) or the specific host address.

const ANY = new Set(['', '0.0.0.0', '::']);
const LOOPBACK = new Set(['127.0.0.1', '::1']);

export const bindOf = (ip = '') => (ANY.has(ip) ? 'all' : LOOPBACK.has(ip) ? 'local' : ip);

/** @param raw Docker's `Ports` from listContainers: [{ IP, PrivatePort, PublicPort, Type }] */
export function summarizePorts(raw = []) {
  const unique = new Map();
  for (const p of raw || []) {
    const host = Number(p.PublicPort);
    const container = Number(p.PrivatePort);
    if (!host || !container) continue; // exposed but not published
    const entry = { host, container, proto: p.Type || 'tcp', bind: bindOf(p.IP) };
    unique.set(`${entry.bind}|${entry.proto}|${host}|${container}`, entry);
  }

  // Merge runs where host and container ports both step by one, per address and protocol.
  const sorted = [...unique.values()].sort((a, b) =>
    a.bind.localeCompare(b.bind) || a.proto.localeCompare(b.proto) || a.host - b.host);
  const out = [];
  for (const p of sorted) {
    const last = out[out.length - 1];
    if (last && last.bind === p.bind && last.proto === p.proto
      && p.host === last.hostEnd + 1 && p.container === last.containerEnd + 1) {
      last.hostEnd = p.host;
      last.containerEnd = p.container;
    } else {
      out.push({ host: p.host, hostEnd: p.host, container: p.container, containerEnd: p.container, proto: p.proto, bind: p.bind });
    }
  }
  return out.sort((a, b) => a.host - b.host || a.proto.localeCompare(b.proto) || a.bind.localeCompare(b.bind));
}

/**
 * A container's configured bindings (`HostConfig.PortBindings` from inspect) in the same shape as `Ports`.
 * Used for stopped containers, which Docker lists without ports. Random host ports (HostPort "") are skipped.
 */
export function bindingsToRaw(portBindings = {}) {
  const raw = [];
  for (const [key, bindings] of Object.entries(portBindings || {})) {
    const [port, proto = 'tcp'] = key.split('/');
    for (const b of bindings || []) {
      raw.push({ IP: b.HostIp || '', PrivatePort: Number(port), PublicPort: Number(b.HostPort) || 0, Type: proto });
    }
  }
  return raw;
}

/**
 * Ports the container listens on inside Docker (the container side), published or not:
 *   { port, portEnd, proto, published }
 * `published` is false for ports only other containers on the same network can reach
 * (declared with EXPOSE, or listed without a host port).
 */
export function summarizeInternal(raw = []) {
  const unique = new Map();
  for (const p of raw || []) {
    const port = Number(p.PrivatePort);
    if (!port) continue;
    const proto = p.Type || 'tcp';
    const key = `${proto}|${port}`;
    const published = Boolean(Number(p.PublicPort)) || Boolean(unique.get(key)?.published);
    unique.set(key, { port, proto, published });
  }
  const sorted = [...unique.values()].sort((a, b) =>
    a.proto.localeCompare(b.proto) || Number(a.published) - Number(b.published) || a.port - b.port);
  const out = [];
  for (const p of sorted) {
    const last = out[out.length - 1];
    if (last && last.proto === p.proto && last.published === p.published && p.port === last.portEnd + 1) {
      last.portEnd = p.port;
    } else {
      out.push({ port: p.port, portEnd: p.port, proto: p.proto, published: p.published });
    }
  }
  return out.sort((a, b) => a.port - b.port || a.proto.localeCompare(b.proto));
}

/** `Config.ExposedPorts` from inspect ({ "8000/tcp": {} }) in the shape of `Ports`, unpublished. */
export function exposedToRaw(exposed = {}) {
  return Object.keys(exposed || {}).map((key) => {
    const [port, proto = 'tcp'] = key.split('/');
    return { PrivatePort: Number(port), PublicPort: 0, Type: proto };
  });
}
