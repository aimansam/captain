// Pure helpers for the Dashboard: container health from Docker's status line, the ranked "Needs
// attention" list, compose projects at a glance, the busiest containers and the trend lines.
import { href } from './router.js';
import { clashCount, portEntries } from './ports.js';
import { isActive } from './containerState.js';

// Exit codes of a container that was stopped on purpose: 0, Ctrl+C, docker stop (SIGTERM, or SIGKILL
// after the timeout).
const STOPPED_ON_PURPOSE = new Set([0, 130, 137, 143]);
const DAY_MS = 86_400_000;

/**
 * 'unhealthy', 'restarting', 'crashed' (exited with an error in the last day), 'starting' or 'ok',
 * from the container list's `state` and Docker's `status` line ("Up 2 hours (unhealthy)",
 * "Exited (1) 5 minutes ago").
 */
export function containerHealth(c) {
  const status = String(c?.status || '');
  if (c?.state === 'restarting' || /^Restarting/.test(status)) return 'restarting';
  if (/\(unhealthy\)/.test(status)) return 'unhealthy';
  if (/\(health: starting\)/.test(status)) return 'starting';
  if (c?.state === 'exited') {
    const m = /^Exited \((\d+)\) (.*)$/.exec(status);
    if (m && !STOPPED_ON_PURPOSE.has(Number(m[1])) && /second|minute|hour/.test(m[2]) && !/days?|weeks?|months?|years?/.test(m[2])) {
      return 'crashed';
    }
  }
  return 'ok';
}

/**
 * A container's state in words: { text, detail, tone: 'bad'|'warn'|'' }. Docker's own line hides
 * the part that matters at its end ("Up 5 days (unhealthy)"), and a container someone stopped is not
 * a problem, while one that exited with an error is.
 */
export function statusWords(c) {
  const status = String(c?.status || '');
  const up = status.replace(/\s*\((?:un)?healthy\)|\s*\(health: starting\)|\s*\(Paused\)/gi, '');
  const health = containerHealth(c);
  if (health === 'unhealthy') return { text: 'Unhealthy', detail: up, tone: 'bad' };
  if (health === 'restarting') return { text: 'Keeps restarting', detail: /\((\d+)\)/.test(status) ? `error ${/\((\d+)\)/.exec(status)[1]}` : '', tone: 'bad' };
  if (health === 'starting') return { text: 'Starting', detail: up, tone: 'warn' };
  if (c?.state === 'paused') return { text: 'Paused', detail: up, tone: 'warn' };
  if (c?.state === 'dead') return { text: 'Dead', detail: '', tone: 'bad' };
  const exit = /^Exited \((\d+)\) ?(.*)$/.exec(status);
  if (exit) {
    return STOPPED_ON_PURPOSE.has(Number(exit[1]))
      ? { text: 'Stopped', detail: exit[2], tone: '' }
      : { text: `Error ${exit[1]}`, detail: exit[2], tone: health === 'crashed' ? 'bad' : 'warn' };
  }
  return { text: up || c?.state || '', detail: '', tone: '' };
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const names = (list, max = 3) => {
  const shown = list.slice(0, max).join(', ');
  return list.length > max ? `${shown} and ${list.length - max} more` : shown;
};
const TONE_ORDER = { bad: 0, warn: 1, info: 2 };

/**
 * Everything that needs a person, worst first: [{ key, tone: 'bad'|'warn'|'info', text, detail, to,
 * action, links? }]. `to` opens the page already on what the item names (a container's logs, a
 * filter, a panel); container items also carry `links`, one per container, to each one's logs.
 * @param o.containers the container list
 * @param o.counts     useSecurityCounts' counts
 * @param o.disk       the System page's disk report ({ free, minFree, low }), or null
 * @param o.actions    recent actions
 * @param o.update     Captain's own update status, or null
 */
export function attentionItems({ containers = [], counts = {}, disk = null, actions = [], update = null, now = Date.now() } = {}) {
  const out = [];
  const add = (item) => out.push(item);
  const by = (h) => containers.filter((c) => containerHealth(c) === h);
  // The first container's logs, and a link to each one's logs.
  const logsOf = (c) => href('containers', c.name, 'logs');
  const containerItem = (key, list, text, label = (c) => c.name) => add({
    key, tone: 'bad', text, detail: names(list.map(label)), to: logsOf(list[0]), action: 'Logs',
    links: list.map((c) => ({ label: label(c), to: logsOf(c) })),
  });

  const unhealthy = by('unhealthy');
  if (unhealthy.length) containerItem('unhealthy', unhealthy, `${plural(unhealthy.length, 'container')} ${unhealthy.length === 1 ? 'is' : 'are'} unhealthy`);
  const restarting = by('restarting');
  if (restarting.length) containerItem('restarting', restarting, `${plural(restarting.length, 'container')} keep${restarting.length === 1 ? 's' : ''} restarting`);
  const crashed = by('crashed');
  if (crashed.length) {
    containerItem('crashed', crashed, `${plural(crashed.length, 'container')} stopped with an error today`, (c) => `${c.name} (${/\((\d+)\)/.exec(c.status)?.[1]})`);
  }
  if (disk?.low) {
    add({ key: 'disk', tone: 'bad', text: 'Disk space is low', detail: 'below the free space patching and rebuilds need', to: href('system'), action: 'Clean up' });
  }

  if (counts.config > 0) {
    add({ key: 'config', tone: 'warn', text: `${plural(counts.config, 'risky container setting')}`, detail: 'high and medium config findings', to: href('security', 'config'), action: 'Fix' });
  }
  if (counts.critical > 0) {
    add({ key: 'critical', tone: 'warn', text: `${plural(counts.critical, 'image')} with fixable critical vulnerabilities`, detail: 'an update or a patch fixes them', to: href('security', 'vulns'), action: 'Review' });
  }
  if (counts.patchAttention > 0) {
    add({ key: 'patch-attention', tone: 'warn', text: `${plural(counts.patchAttention, 'patched image')} need${counts.patchAttention === 1 ? 's' : ''} attention`, detail: 'stale, failed or not switched', to: href('patch', 'attention'), action: 'Open' });
  }
  const clashes = clashCount(portEntries(containers));
  if (clashes) {
    add({ key: 'ports', tone: 'warn', text: `${plural(clashes, 'host port')} wanted by two containers`, detail: 'only one of them can start', to: href('ports', 'conflicts'), action: 'Ports' });
  }
  const failed = actions.filter((a) => ['failed', 'interrupted', 'rolled-back'].includes(a.status) && now - (a.endedAt || a.at || 0) < DAY_MS);
  if (failed.length) {
    add({ key: 'failed', tone: 'warn', text: `${plural(failed.length, 'action')} failed today`, detail: names([...new Set(failed.map((a) => `${a.kind} ${a.target}`.trim()))]), to: href('system', 'activity', 'failed'), action: 'Activity' });
  }

  if (update?.newVersion) {
    add({ key: 'captain', tone: 'info', text: `Captain ${update.newVersion} is out`, detail: `you run ${update.current || 'a development build'}`, to: href('system', 'updates'), action: 'Update' });
  }
  if (counts.patchable > 0) {
    add({ key: 'patchable', tone: 'info', text: `${plural(counts.patchable, 'image')} can be patched`, detail: 'copa fixes their packages in place', to: href('patch', 'patchable'), action: 'Patch' });
  }
  if (counts.updates > 0) {
    add({ key: 'updates', tone: 'info', text: `${plural(counts.updates, 'image')} ha${counts.updates === 1 ? 's' : 've'} a newer build or version`, detail: 'see what it fixes before you pull', to: href('security', 'updates'), action: 'Review' });
  }
  if (counts.unscanned > 0) {
    add({ key: 'unscanned', tone: 'info', text: `${plural(counts.unscanned, 'image')} not scanned yet`, detail: 'their vulnerabilities aren’t in the score', to: href('security', 'vulns'), action: 'Scan' });
  }
  if (counts.changes > 0) {
    add({ key: 'changes', tone: 'info', text: `${plural(counts.changes, 'change')} to review`, detail: 'findings fixed or new since your last review', to: href('security', 'changes'), action: 'Review' });
  }
  return out.sort((a, b) => TONE_ORDER[a.tone] - TONE_ORDER[b.tone]);
}

/** Each compose project's containers: [{ name, running, total, state: 'up'|'partial'|'down' }], troubled first. */
export function projectStates(containers = []) {
  const map = new Map();
  for (const c of containers) {
    if (!c.project) continue;
    const p = map.get(c.project) || { name: c.project, running: 0, active: 0, total: 0 };
    p.total += 1;
    if (c.state === 'running') p.running += 1;
    if (isActive(c)) p.active += 1;
    map.set(c.project, p);
  }
  const rank = { partial: 0, up: 1, down: 2 };
  return [...map.values()]
    .map(({ active, ...p }) => ({ ...p, state: p.running === p.total ? 'up' : active ? 'partial' : 'down' }))
    .sort((a, b) => rank[a.state] - rank[b.state] || a.name.localeCompare(b.name));
}

/** The `n` running containers using the most of `key` ('cpu' or 'memUsed'): [{ c, value }]. */
export function topBy(containers = [], stats = {}, key = 'cpu', n = 5) {
  return containers
    .filter((c) => stats[c.id] && c.state === 'running')
    .map((c) => ({ c, value: stats[c.id][key] || 0 }))
    .sort((a, b) => b.value - a.value || a.c.name.localeCompare(b.c.name))
    .slice(0, n);
}

/** Adds a sample to a series, keeping the last `max` (200 samples of 3 s = 10 minutes). */
export const pushSample = (series, value, max = 200) => [...series, value].slice(-max);

/** SVG polyline points for a trend line `w` wide and `h` high; '' with fewer than two samples.
    `headroom` above 1 leaves that much room over the highest one. */
export function sparkPoints(values = [], w = 100, h = 24, floor = 0, headroom = 1) {
  if (values.length < 2) return '';
  const lo = Math.min(floor, ...values);
  const hi = Math.max(...values) * headroom;
  const span = hi - lo || 1;
  return values
    .map((v, i) => `${((i / (values.length - 1)) * w).toFixed(1)},${(h - ((v - lo) / span) * h).toFixed(1)}`)
    .join(' ');
}
