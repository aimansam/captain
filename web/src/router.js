import { useEffect, useState } from 'react';

// Tiny hash router: #/security/updates -> ['security', 'updates']. Hash URLs need nothing from
// the server, keep working behind any reverse-proxy path, and give back/forward and bookmarks.
const parse = () => (window.location.hash || '')
  .replace(/^#\/?/, '')
  .split('/')
  .filter(Boolean)
  .map((p) => { try { return decodeURIComponent(p); } catch { return p; } });

export function useRoute() {
  const [route, setRoute] = useState(parse);
  useEffect(() => {
    const on = () => setRoute(parse());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

export const href = (...parts) => `#/${parts.filter(Boolean).map(encodeURIComponent).join('/')}`;
export const go = (...parts) => { window.location.hash = href(...parts); };

export const SECURITY_PAGES = ['overview', 'config', 'vulns', 'updates', 'changes'];

/** The page a route shows, with defaults for unknown or partial paths. */
export function pageOf(route) {
  const [section, sub, id] = route;
  if (section === 'ports') return { section: 'ports' };
  if (section === 'security') {
    return { section: 'security', page: SECURITY_PAGES.includes(sub) ? sub : 'overview', imageId: sub === 'vulns' ? id || null : null };
  }
  return { section: 'containers' };
}
