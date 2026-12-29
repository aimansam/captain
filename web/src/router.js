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

export const SECURITY_PAGES = ['overview', 'vulns', 'updates', 'config', 'changes'];
// Filters a link can open a page on (image IDs start with sha256:, so these can't clash with one).
export const PATCH_VIEWS = ['attention', 'patchable', 'progress', 'patched', 'blocked'];
export const PORT_FILTERS = ['network', 'local', 'conflicts'];
export const ACTIVITY_GROUP_KEYS = ['deploy', 'patch', 'compose', 'containers', 'cleanup', 'settings', 'failed'];
export const CONTAINER_TABS = ['overview', 'logs'];
export const DASHBOARD_PAGES = ['overview', 'resources'];
export const SYSTEM_PAGES = ['overview', 'captain', 'activity'];
export const SETTINGS_PAGES = ['general', 'patching', 'access', 'users', 'notifications', 'container'];

/** The page a route shows, with defaults for unknown or partial paths. */
export function pageOf(route) {
  const [section, sub, id] = route;
  // #/containers/<name>[/<tab>]: the list with one container open in the drawer
  if (section === 'containers' && sub) {
    return { section: 'containers', container: sub, tab: CONTAINER_TABS.includes(id) ? id : 'overview' };
  }
  if (section === 'containers') return { section: 'containers' };
  // #/ports[/conflicts|network|local]: the Ports page, optionally on one filter
  if (section === 'ports') return PORT_FILTERS.includes(sub) ? { section: 'ports', filter: sub } : { section: 'ports' };
  // #/system[/captain | /activity[/<group>]]: one tab of System, Activity optionally filtered.
  // #/system/updates is the Captain tab, scrolled to its Updates panel.
  if (section === 'system') {
    if (sub === 'updates') return { section: 'system', tab: 'captain', focus: 'updates' };
    if (sub === 'activity') return { section: 'system', tab: 'activity', group: ACTIVITY_GROUP_KEYS.includes(id) ? id : 'all' };
    return { section: 'system', tab: SYSTEM_PAGES.includes(sub) ? sub : 'overview' };
  }
  // #/settings[/patching|access|users|notifications|container]: one tab of Settings, General by default
  if (section === 'settings') return { section: 'settings', tab: SETTINGS_PAGES.includes(sub) ? sub : 'general' };
  // #/compose (every project) and #/compose/new[/<template>] (create one, optionally from a starter template)
  if (section === 'compose') return { section: 'compose', project: null, create: sub === 'new', template: (sub === 'new' && id) || null };
  // #/projects/<name>/compose[/fix/<container>/<check>[/accept] | /image/<from>/<to>]
  if (section === 'projects' && sub && id === 'compose') {
    const [, , , kind, x, y, z] = route;
    return {
      section: 'compose',
      project: sub,
      fix: kind === 'fix' && x && y ? { container: x, check: y, accept: z === 'accept' } : null,
      image: kind === 'image' && x && y ? { from: x, to: y } : null,
    };
  }
  // #/patch[/<imageId>]: every patchable and patched image, one open in the drawer
  // #/patch/<view>: one section of the Patch page (a chip), e.g. #/patch/attention
  if (section === 'patch' && PATCH_VIEWS.includes(sub)) return { section: 'patch', imageId: null, view: sub };
  if (section === 'patch') return { section: 'patch', imageId: sub || null };
  // #/security/config/<check>[/<container>]: that check opened, and one container's fix in the drawer
  if (section === 'security' && sub === 'config') {
    return { section: 'security', page: 'config', imageId: null, check: id || null, container: (id && route[3]) || null };
  }
  if (section === 'security') {
    return { section: 'security', page: SECURITY_PAGES.includes(sub) ? sub : 'overview', imageId: ['vulns', 'updates'].includes(sub) ? id || null : null };
  }
  // #/dashboard[/resources], and #/ and anything unknown: the Dashboard
  return { section: 'dashboard', tab: section === 'dashboard' && DASHBOARD_PAGES.includes(sub) ? sub : 'overview' };
}

/** Link to a project's compose editor, optionally with a proposal to review. */
export const composeHref = (project, proposal = null) => {
  if (proposal?.fix) return href('projects', project, 'compose', 'fix', proposal.fix.container, proposal.fix.check, proposal.fix.accept && 'accept');
  if (proposal?.image) return href('projects', project, 'compose', 'image', proposal.image.from, proposal.image.to);
  return href('projects', project, 'compose');
};
