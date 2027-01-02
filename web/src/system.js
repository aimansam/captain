// Pure helpers for the System page: activity filters, the disk bar and the restore preview.

/** Activity filter chips: [key, label, test]. */
export const ACTIVITY_GROUPS = [
  ['all', 'All', () => true],
  ['deploy', 'Updates and rebuilds', (a) => ['update', 'rebuild', 'rollback', 'promote', 'deploy'].includes(a.kind) || String(a.kind || '').startsWith('self-update')],
  ['patch', 'Patches', (a) => ['patch', 'apply', 'revert'].includes(a.kind)],
  ['compose', 'Compose', (a) => String(a.kind || '').startsWith('compose')],
  ['containers', 'Containers', (a) => a.kind === 'container'],
  ['cleanup', 'Cleanup', (a) => a.kind === 'cleanup'],
  ['settings', 'Settings', (a) => ['settings', 'captain-settings', 'user'].includes(a.kind)],
  ['failed', 'Failed', (a) => !['done', 'running', 'queued'].includes(a.status)],
];

// What an action did, where its kind alone doesn't say it.
const ACTION_LABEL = {
  apply: 'Switch to the patched copy',
  revert: 'Back to the original image',
  'compose-create': 'New project',
  'compose-edit': 'Compose edit',
  'compose-restore': 'Compose file restored',
  'compose-delete': 'Project deleted',
  'captain-settings': 'Captain’s container',
  'self-update': 'Captain update',
  'self-update-edit': 'Captain update',
  'self-update-settings': 'Automatic updates',
};

/** An action's kind in words: "compose-create" is "New project", "patch" is "Patch". */
export function actionLabel(kind) {
  const k = String(kind || 'action');
  return ACTION_LABEL[k] || (k[0].toUpperCase() + k.slice(1)).replaceAll('-', ' ');
}

/** How many actions fall in each group. */
export function activityCounts(items = []) {
  return Object.fromEntries(ACTIVITY_GROUPS.map(([key, , test]) => [key, items.filter(test).length]));
}

export function filterActivity(items = [], group = 'all') {
  const g = ACTIVITY_GROUPS.find(([key]) => key === group) || ACTIVITY_GROUPS[0];
  return items.filter(g[2]);
}

/** The disk bar's parts, largest first, each with its share of what Docker uses. */
export function diskParts(disk) {
  if (!disk) return [];
  const parts = [
    ['images', 'Images', disk.images],
    ['volumes', 'Volumes', disk.volumes],
    ['buildCache', 'Build cache', disk.buildCache],
    ['containers', 'Containers', disk.containers],
  ].map(([key, label, bytes]) => ({ key, label, bytes: bytes || 0 }));
  const total = parts.reduce((n, p) => n + p.bytes, 0);
  return parts
    .filter((p) => p.bytes > 0)
    .sort((a, b) => b.bytes - a.bytes)
    .map((p) => ({ ...p, share: total ? p.bytes / total : 0 }));
}

// What each state file in a backup holds, for the restore preview.
const FILE_LABEL = {
  'applied-patches.json': 'patched images in use',
  'app-patches.json': 'app patch builds',
  'patches.json': 'system patch builds',
  'config-review.json': 'config review notes',
  'rebuild-jobs.json': 'rebuild jobs',
  'scan-history.json': 'scan history',
  'scan-results.json': 'scan results',
  'score-history.json': 'security score history',
  'deploys.json': 'deploy records',
  'action-history.json': 'actions',
};

const sizeOf = (v) => (Array.isArray(v) ? v.length : v && typeof v === 'object' ? Object.keys(v).length : 0);

/**
 * Read a chosen backup file for the restore preview: what it holds, and why it can't be restored
 * when it can't. The server checks it again.
 */
export function backupSummary(text) {
  let data;
  try { data = JSON.parse(text); } catch { return { ok: false, error: 'This file isn’t JSON.' }; }
  if (!data || data.format !== 'captain-backup') return { ok: false, error: 'This isn’t a Captain backup.' };
  if (data.version !== 1) return { ok: false, error: `This backup is version ${data.version}; this Captain reads version 1.` };
  const entries = Object.entries(data.files && typeof data.files === 'object' ? data.files : {});
  const files = entries
    .filter(([name]) => FILE_LABEL[name])
    .map(([name, value]) => ({ name, label: FILE_LABEL[name], items: sizeOf(value) }));
  const ignored = entries.filter(([name]) => !FILE_LABEL[name]).map(([name]) => name);
  if (!files.length) return { ok: false, error: 'This backup holds no state Captain recognises.', ignored };
  return { ok: true, createdAt: data.createdAt || null, files, ignored, data };
}
