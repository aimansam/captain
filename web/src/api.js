export class UnauthorizedError extends Error {}

async function request(path, options = {}) {
  const res = await fetch(`/api${path}`, {
    credentials: 'same-origin',
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    ...options,
  });
  if (res.status === 401 && path !== '/login') throw new UnauthorizedError();
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    // `line` points the compose editor at the line `docker compose config` complained about;
    // `output` is the log of a compose command that failed; `renewed` says a wrong setup code
    // was the last try allowed, so Captain made a new one.
    throw Object.assign(new Error(body.error || `request failed (${res.status})`), {
      status: res.status, line: body.line ?? null, output: body.output ?? null, renewed: body.renewed === true,
    });
  }
  return res;
}

const json = async (path, options) => (await request(path, options)).json();

export const api = {
  me: () => json('/me'),
  // Without a name it is the main password, an admin's.
  login: (name, password) => json('/login', { method: 'POST', body: JSON.stringify({ name, password }) }),
  logout: () => json('/logout', { method: 'POST' }),
  setup: (code, password) => json('/setup', { method: 'POST', body: JSON.stringify({ code, password }) }),
  containers: () => json('/containers'),
  templates: () => json('/templates'),
  stats: () => json('/stats'),
  system: () => json('/system'),
  overview: () => json('/overview'),
  systemInfo: () => json('/system/info'),
  updateStatus: () => json('/system/update'),
  updateCheck: () => json('/system/update/check', { method: 'POST' }),
  updateStart: () => json('/system/update', { method: 'POST' }),
  updateEditPreview: () => json('/system/update/edit'),
  updateEditApply: (body) => json('/system/update/edit', { method: 'POST', body: JSON.stringify(body) }),
  updateSettings: (body) => json('/system/update/settings', { method: 'PUT', body: JSON.stringify(body) }),
  settings: () => json('/settings'),
  saveSettings: (changes) => json('/settings', { method: 'PUT', body: JSON.stringify({ changes }) }),
  changePassword: (current, next) => json('/settings/password', { method: 'POST', body: JSON.stringify({ current, next }) }),
  // An account's own password; the main one is changePassword.
  changeOwnPassword: (current, next) => json('/account/password', { method: 'POST', body: JSON.stringify({ current, next }) }),
  users: () => json('/settings/users'),
  addUser: (body) => json('/settings/users', { method: 'POST', body: JSON.stringify(body) }),
  updateUser: (id, body) => json(`/settings/users/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(body) }),
  removeUser: (id) => json(`/settings/users/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  setOnboarding: (done) => json('/settings/onboarding', { method: 'PUT', body: JSON.stringify({ done }) }),
  containerSettings: () => json('/settings/container'),
  containerSettingsPreview: (body) => json('/settings/container/preview', { method: 'POST', body: JSON.stringify(body) }),
  containerSettingsApply: (body) => json('/settings/container', { method: 'POST', body: JSON.stringify(body) }),
  containerSettingsConfirm: () => json('/settings/container/confirm', { method: 'POST' }),
  containerSettingsUndo: () => json('/settings/container/undo', { method: 'POST' }),
  systemRestore: (backup) => json('/system/restore', { method: 'POST', body: JSON.stringify(backup) }),
  containerAction: (id, action) => json(`/containers/${id}/${action}`, { method: 'POST' }),
  setAutoStart: (id, enabled) =>
    json(`/containers/${id}/autostart`, { method: 'POST', body: JSON.stringify({ enabled }) }),
  cleanupPreview: () => json('/cleanup/preview'),
  cleanup: (selection) => json('/cleanup', { method: 'POST', body: JSON.stringify(selection) }),
  rebuild: (name, pull) =>
    json(`/projects/${encodeURIComponent(name)}/rebuild`, { method: 'POST', body: JSON.stringify({ pull }) }),
  rollbackProject: (name) =>
    json(`/projects/${encodeURIComponent(name)}/rollback`, { method: 'POST', body: '{}' }),
  job: (id) => json(`/jobs/${id}`),
  composeFiles: (project, { fix = null, image = null } = {}) => {
    const q = new URLSearchParams();
    if (fix) {
      q.set('container', fix.container);
      q.set('check', fix.check);
      if (fix.accept) q.set('accept', '1');
    } else if (image) {
      q.set('from', image.from);
      q.set('to', image.to);
    }
    const qs = q.toString();
    return json(`/projects/${encodeURIComponent(project)}/compose${qs ? `?${qs}` : ''}`);
  },
  composeVersion: (project, id) => json(`/projects/${encodeURIComponent(project)}/compose/versions/${encodeURIComponent(id)}`),
  composeSave: (project, body) =>
    json(`/projects/${encodeURIComponent(project)}/compose`, { method: 'PUT', body: JSON.stringify(body) }),
  composeRestore: (project, id, rebuild = false) =>
    json(`/projects/${encodeURIComponent(project)}/compose/restore`, { method: 'POST', body: JSON.stringify({ id, rebuild }) }),
  composeProjects: () => json('/compose'),
  composeCreate: (body) => json('/compose/projects', { method: 'POST', body: JSON.stringify(body) }),
  composeDeletePreview: (name) => json(`/compose/projects/${encodeURIComponent(name)}/delete`),
  composeAdoptPreview: (name) => json(`/compose/projects/${encodeURIComponent(name)}/adopt`),
  composeAdopt: (name, body) => json(`/compose/projects/${encodeURIComponent(name)}/adopt`, { method: 'POST', body: JSON.stringify(body) }),
  composeDelete: (name, body) =>
    json(`/compose/projects/${encodeURIComponent(name)}/delete`, { method: 'POST', body: JSON.stringify(body) }),
  securityChecks: () => json('/security/checks'),
  securityStatus: () => json('/security/status'),
  securityProgress: () => json('/security/progress'),
  securityImages: () => json('/security/images'),
  securityImage: (id) => json(`/security/images/${encodeURIComponent(id)}`),
  securityScan: (body) => json('/security/scan', { method: 'POST', body: JSON.stringify(body) }),
  securityFix: (id, check) => json(`/security/fix/${encodeURIComponent(id)}/${encodeURIComponent(check)}`),
  securityReview: () => json('/security/review', { method: 'POST' }),
  securityUpdates: (body) => json('/security/updates', { method: 'POST', body: JSON.stringify(body) }),
  securityCompare: (imageId, tag) => json('/security/compare', { method: 'POST', body: JSON.stringify({ imageId, tag }) }),
  securityScore: () => json('/security/score'),
  securityPatch: (imageId, apply = false) => json('/security/patch', { method: 'POST', body: JSON.stringify({ imageId, apply }) }),
  securityPatchAll: (apply = false) => json('/security/patch', { method: 'POST', body: JSON.stringify({ all: true, apply }) }),
  securityApply: (imageId, source = 'os') =>
    json('/security/apply', { method: 'POST', body: JSON.stringify({ imageId, source }) }),
  securityRevert: (imageId) => json('/security/revert', { method: 'POST', body: JSON.stringify({ imageId }) }),
  securityActions: () => json('/security/actions'),
  projectAction: (name, action) =>
    json(`/projects/${encodeURIComponent(name)}/${action}`, { method: 'POST' }),
  logs: async (id, tail = 200) => (await request(`/containers/${id}/logs?tail=${tail}`)).text(),
};

export const fmtBytes = (n) => {
  if (!n) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1);
  return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${units[i]}`;
};

export const ago = (ms) => {
  if (!ms) return 'never';
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
};
