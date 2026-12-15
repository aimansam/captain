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
    throw new Error(body.error || `request failed (${res.status})`);
  }
  return res;
}

const json = async (path, options) => (await request(path, options)).json();

export const api = {
  me: () => json('/me'),
  login: (password) => json('/login', { method: 'POST', body: JSON.stringify({ password }) }),
  logout: () => json('/logout', { method: 'POST' }),
  containers: () => json('/containers'),
  templates: () => json('/templates'),
  stats: () => json('/stats'),
  system: () => json('/system'),
  overview: () => json('/overview'),
  containerAction: (id, action) => json(`/containers/${id}/${action}`, { method: 'POST' }),
  setAutoStart: (id, enabled) =>
    json(`/containers/${id}/autostart`, { method: 'POST', body: JSON.stringify({ enabled }) }),
  cleanupPreview: () => json('/cleanup/preview'),
  cleanup: (selection) => json('/cleanup', { method: 'POST', body: JSON.stringify(selection) }),
  rebuild: (name, pull) =>
    json(`/projects/${encodeURIComponent(name)}/rebuild`, { method: 'POST', body: JSON.stringify({ pull }) }),
  rollbackProject: (name) =>
    json(`/projects/${encodeURIComponent(name)}/rollback`, { method: 'POST', body: '{}' }),
  promoteProject: (name, to) =>
    json(`/projects/${encodeURIComponent(name)}/promote`, { method: 'POST', body: JSON.stringify({ to }) }),
  job: (id) => json(`/jobs/${id}`),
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
  autoUpdate: () => json('/security/auto-update'),
  autoUpdateSet: (body) => json('/security/auto-update', { method: 'POST', body: JSON.stringify(body) }),
  autoUpdateApprove: (id) => json('/security/auto-update/approve', { method: 'POST', body: JSON.stringify({ id }) }),
  autoUpdateDismiss: (id) => json('/security/auto-update/dismiss', { method: 'POST', body: JSON.stringify({ id }) }),
  updateAll: () => json('/security/update-all', { method: 'POST' }),
  securityScore: () => json('/security/score'),
  securityPatch: (imageId, apply = false) => json('/security/patch', { method: 'POST', body: JSON.stringify({ imageId, apply }) }),
  securityPatchAll: (apply = false) => json('/security/patch', { method: 'POST', body: JSON.stringify({ all: true, apply }) }),
  securityApply: (imageId, source = 'os') =>
    json('/security/apply', { method: 'POST', body: JSON.stringify({ imageId, source }) }),
  securityRevert: (imageId) => json('/security/revert', { method: 'POST', body: JSON.stringify({ imageId }) }),
  securityActions: () => json('/security/actions'),
  securityCatalog: () => json('/security/catalog'),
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
