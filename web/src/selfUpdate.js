// Pure helpers for updating Captain itself: what the System page's Updates panel says and offers,
// and when an update in progress has finished.

/**
 * What the panel says about an update status from the server.
 * @returns { headline, tone: 'ok'|'new'|'muted', action: 'update'|'review'|'manual'|null, button, badge }
 */
export function updateSummary(s) {
  if (!s) return { headline: '', tone: 'muted', action: null, button: '', badge: false };
  const tag = s.ref ? s.ref.slice(s.ref.lastIndexOf(':') + 1) : '';
  let headline;
  let tone = 'new';
  if (s.newVersion) headline = `Version ${s.newVersion} is out`;
  else if (s.newerBuild) headline = `A newer build of ${tag ? `\`${tag}\`` : 'this version'} is out`;
  else if (s.current) {
    headline = s.latest ? `Captain ${s.current} is the newest version` : `Captain ${s.current}`;
    tone = s.latest ? 'ok' : 'muted';
  } else {
    headline = 'A development build';
    tone = 'muted';
  }
  if (!s.available) return { headline, tone, action: null, button: '', badge: false };
  const action = s.mode === 'pull' ? 'update' : s.mode === 'edit' ? 'review' : 'manual';
  const button = action === 'update'
    ? (s.newVersion ? `Update to ${s.newVersion}` : 'Update to the newest build')
    : action === 'review' ? `Review the change for ${s.newVersion}…` : '';
  // A rebuild of the same version doesn't need anyone's attention on every page.
  return { headline, tone, action, button, badge: Boolean(s.newVersion) };
}

/** `HH:00` for each hour of the day, for the automatic update's time. */
export const HOURS = Array.from({ length: 24 }, (_, h) => [h, `${String(h).padStart(2, '0')}:00`]);

/** The server's clock, as the panel shows it next to the hour. */
export function serverClock(t) {
  if (!t) return '';
  const hm = `${String(t.hour).padStart(2, '0')}:${String(t.minute).padStart(2, '0')}`;
  return t.zone ? `${hm} ${t.zone}` : hm;
}

/**
 * Where an update started at `startedAt` stands, from the newest status (null while Captain doesn't
 * answer): 'running' (the helper is working), 'restarting' (no answer), 'done' (a result newer
 * than the start) or 'waiting' (started, the helper not seen yet).
 */
export function updatePhase(status, startedAt) {
  if (!status) return 'restarting';
  if (status.running) return 'running';
  if (status.lastResult && status.lastResult.at >= startedAt) return 'done';
  return 'waiting';
}

/** What stands above the release notes: how many versions the update brings. */
export const notesTitle = (s) =>
  (s?.notes?.length > 1 ? `What the update changes, over ${s.notes.length} versions since ${s.current}:` : 'What the update changes:');

/** A finished update's line for the panel. */
export function resultLine(r) {
  if (!r) return '';
  if (r.outside) return `Updated outside Captain${r.from ? `: ${r.from} → ${r.to}` : ` to ${r.to}`}`;
  // A build update names no version beforehand; the version that ran afterwards says what it was.
  const to = r.status === 'updated' && r.version ? r.version : r.to;
  const rebuild = r.from && (to === r.from || to === 'the newest build');
  const versions = rebuild ? `to the newest build of ${r.from}` : r.from && to ? `${r.from} → ${to}` : '';
  const what = [r.auto ? 'Automatic update' : 'Update', versions].filter(Boolean).join(' ');
  if (r.status === 'updated') return `${what}: done`;
  if (r.status === 'current') return `${what}: Captain already ran the newest image`;
  return `${what}: ${r.status === 'rolled-back' ? 'rolled back' : 'failed'}${r.detail ? `, ${r.detail}` : ''}`;
}
