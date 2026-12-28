// Single sign-on through a reverse proxy: the proxy signs people in and puts their name in a
// header. Anyone can send a header, so it only counts on a connection that comes from the proxy.

/** True when TRUST_PROXY says where the proxy is. A hop count or `true` fits every address. */
const namesProxy = (trust) => Boolean(trust) && typeof trust !== 'number' && trust !== true;

/** The signed-in user a request's proxy vouches for, or null. */
export function createSso(app, { env = process.env, warn = console.warn } = {}) {
  const header = String(env.CAPTAIN_SSO_HEADER || '');
  const role = ['admin', 'operator', 'viewer'].includes(env.CAPTAIN_SSO_ROLE) ? env.CAPTAIN_SSO_ROLE : 'viewer';
  const enabled = Boolean(header) && env.CAPTAIN_SSO_TRUST_PROXY === 'true';

  // Once per reason and proxy setting: the page polls every few seconds.
  const warned = new Set();
  const ignored = (trust, why) => {
    const key = `${why}|${trust}`;
    if (warned.has(key)) return null;
    warned.add(key);
    warn(`Single sign-on: ignored the ${header} header: ${why}`);
    return null;
  };

  const user = (req) => {
    if (!enabled) return null;
    const value = String(req.get(header) || '').trim();
    if (!value || value.length > 200) return null;
    // The proxy setting can change on the Settings page, so it's read for each request.
    const trust = app.get('trust proxy');
    if (!namesProxy(trust)) return ignored(trust, 'set TRUST_PROXY to the proxy\'s address or subnet (a hop count or true doesn\'t say which address may send it)');
    const from = req.socket.remoteAddress;
    if (!app.get('trust proxy fn')(from, 0)) {
      return ignored(trust, `it came from ${String(from).replace(/^::ffff:/, '')}, which isn't in TRUST_PROXY`);
    }
    return value;
  };

  return { user, role };
}
