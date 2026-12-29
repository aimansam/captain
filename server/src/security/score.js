import fs from 'node:fs';
import path from 'node:path';

// Exposure, fix-first priority and the overall security score. Pure functions over what the
// security endpoints already return, so the real and demo backends score the same way.

// How reachable a container is: published on the network, only on the Docker host, through the
// host network (any port it opens), or only to other containers.
export const EXPOSURE_RANK = { internal: 0, local: 1, host: 2, public: 3 };
const WEIGHT = { internal: 0.6, local: 1, host: 1.5, public: 1.5 };
const reachable = (level) => level === 'public' || level === 'host';

const portLabel = (p) => `${p.hostEnd > p.host ? `${p.host}-${p.hostEnd}` : p.host}${p.proto === 'udp' ? '/udp' : ''}`;

/** @param c a container from listContainers: { ports: [{ host, hostEnd, proto, bind }], hostNetwork } */
export function containerExposure(c) {
  if (c.hostNetwork) return { level: 'host', ports: [] };
  const ports = c.ports || [];
  const open = ports.filter((p) => p.bind !== 'local');
  if (open.length) return { level: 'public', ports: open.map(portLabel) };
  if (ports.length) return { level: 'local', ports: ports.map(portLabel) };
  return { level: 'internal', ports: [] };
}

/** The most exposed of an image's containers decides; ports are those of that level. */
export function imageExposure(names, containersByName) {
  let best = { level: 'internal', ports: [], containers: [] };
  for (const n of names) {
    const c = containersByName.get(n);
    if (!c) continue;
    const e = containerExposure(c);
    if (EXPOSURE_RANK[e.level] > EXPOSURE_RANK[best.level]) best = { ...e, containers: [n] };
    else if (e.level === best.level && e.level !== 'internal') {
      best = { ...best, ports: [...new Set([...best.ports, ...e.ports])], containers: [...best.containers, n] };
    }
  }
  return { ...best, ports: best.ports.slice(0, 6) };
}

const n = (x) => Number(x) || 0;

// While an image is scanned again, or when that failed, its last finished scan still stands.
const OLD_SCAN_MS = 7 * 86_400_000;
const isScanned = (i) => Boolean(i.counts);

/** How urgent an image's findings are: fixable ones weigh most, and more so when it's reachable. */
export function priorityOf(image) {
  if (!isScanned(image)) return 0;
  const f = image.fixableCounts || {};
  const c = image.counts;
  const fixable = n(f.critical) * 10 + n(f.high) * 4 + n(f.medium) + n(f.low) * 0.1;
  const unfixed = (n(c.critical) - n(f.critical)) * 1 + (n(c.high) - n(f.high)) * 0.3;
  return Math.round(WEIGHT[image.exposure?.level || 'internal'] * (fixable + unfixed) * 10) / 10;
}

/**
 * Raise this when a change here, or in what the checks count, moves scores by itself: days scored
 * another way are never compared, so an update doesn't look like progress. 1: until 0.18.0.
 * 2: until 0.19.1, points out of a fixed share for each part.
 */
export const SCORE_VERSION = 3;

// The share of what is left of the score that one problem takes. Each is of the whole, so a single
// bad one shows, however clean the rest is.
const CONFIG_RISK = { high: 0.15, medium: 0.03 };
const REACH = 4 / 3; // a setting on a container reachable from the network counts a third more
// Low findings are advice: together they approach this and never pass it.
const LOW_MAX = 0.1;
const LOW_STEP = 0.02;
// The most one image can take, and how fast its findings get there.
const IMAGE_MAX = { internal: 0.25, local: 0.35, host: 0.5, public: 0.5 };
const FINDING = { critical: 0.47, high: 0.12, medium: 0.02, unfixedCritical: 0.06, unfixedHigh: 0.01 };
// A critical vulnerability, or a base without security fixes, that can be reached from the network
// takes at least this: enough that there is no A while it's there.
const REACHABLE_MIN = 0.11;
const EOL_RISK = 0.05;
const NEWER_BUILD_RISK = 0.01;
const UNSCANNED_MAX = 0.4; // when nothing is scanned; less by the share that is
const DAEMON_RISK = { high: 0.6, other: 0.1 };

const PARTS = [
  { key: 'config', label: 'Container settings' },
  { key: 'vulns', label: 'Vulnerabilities' },
  { key: 'upkeep', label: 'Updates and coverage' },
  { key: 'daemon', label: 'Docker daemon' },
];

export const gradeOf = (s) => (s >= 90 ? 'A' : s >= 75 ? 'B' : s >= 60 ? 'C' : s >= 45 ? 'D' : 'F');

const round1 = (x) => Math.round(x * 10) / 10;
const nameOf = (i) => i.tags?.[0] || i.ref || i.imageId?.slice(7, 19) || 'image';
const plural = (k, one, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;

/** Whether copa (system packages) or an app build can patch the image now. */
export const canPatch = (i) => Boolean((i.patch?.available && i.patch?.plan?.ok) || i.patch?.appPlan?.ok);

/** Whether the registry has a newer build, patch or minor version of the image's tag. */
export const hasUpdate = (i) => {
  const u = i.update;
  return Boolean(u?.status === 'done' && u.inRegistry !== false && (u.newerBuild || u.candidates?.patch || u.candidates?.minor));
};

// Risks are added up as logarithms: taking 20% and then 10% of what is left is the sum of both.
const load = (risk) => -Math.log(1 - risk);
const riskOf = (sum) => 1 - Math.exp(-sum);

/**
 * Problems of one kind: the worst counts in full, the next ones less and less, so forty containers
 * with the same habit aren't forty times as bad. One more always costs something, and fixing any of
 * them always gives something back.
 */
const lessEach = (list) => [...list].sort((a, b) => b.load - a.load).map((x, i) => ({ ...x, load: x.load / Math.sqrt(i + 1) }));

/** What an image's findings take: more when they can be fixed and reached, each further one less. */
function imageRisk(i) {
  const at = i.exposure?.level || 'internal';
  const f = i.fixableCounts || {};
  const of = (weight, count) => weight * Math.sqrt(Math.max(0, count));
  const amount = of(FINDING.critical, n(f.critical)) + of(FINDING.high, n(f.high)) + of(FINDING.medium, n(f.medium))
    + of(FINDING.unfixedCritical, n(i.counts.critical) - n(f.critical)) + of(FINDING.unfixedHigh, n(i.counts.high) - n(f.high));
  const risk = IMAGE_MAX[at] * (1 - Math.exp(-WEIGHT[at] * amount));
  return reachable(at) && n(i.counts.critical) > 0 ? Math.max(REACHABLE_MIN, risk) : risk;
}

const REACH_TEXT = { public: ', reachable from the network', host: ', on the host network' };

function imageDetail(i) {
  const f = i.fixableCounts || {};
  const list = (counts, keys) => keys.map((k) => counts[k] > 0 && `${counts[k]} ${k}`).filter(Boolean).join(', ');
  const fixable = list({ critical: n(f.critical), high: n(f.high) }, ['critical', 'high']) || list({ medium: n(f.medium) }, ['medium']);
  const unfixed = list({ critical: n(i.counts.critical) - n(f.critical), high: n(i.counts.high) - n(f.high) }, ['critical', 'high']);
  return [fixable && `${fixable} fixable`, unfixed && `${unfixed} without a fix`].filter(Boolean).join('; ') + (REACH_TEXT[i.exposure?.level] || '');
}

/**
 * The overall score: it starts at 100 and every problem takes a share of what is left, depending on
 * how bad it is, how many there are, whether there is a fix and whether the network can reach it.
 * So the items and the parts multiply out to the score, nothing is capped by the kind of problem it
 * is, and healthy containers don't make up for a bad one. Every item says what it takes (`risk`, in
 * percent) and links to the page that fixes it.
 *
 * @param o.checks     securityChecks().checks: [{ check, title, severity, containers: [{ name, ignored, stopped }] }]
 * @param o.daemon     securityChecks().daemon: { findings: [{ title, severity }] }
 * @param o.images     securityImages() entries, with exposure
 * @param o.containers listContainers() entries, for how reachable each one is
 */
export function computeScore({ checks = [], daemon = {}, images = [], containers = [], now = Date.now() }) {
  const items = { config: [], vulns: [], upkeep: [], daemon: [] };
  const byName = new Map(containers.map((c) => [c.name, c]));
  const reaches = (name) => byName.has(name) && reachable(containerExposure(byName.get(name)).level);

  // Stopped containers are listed on the page but can't be broken into, so they cost nothing.
  const open = checks
    .map((c) => ({ ...c, containers: c.containers.filter((x) => !x.ignored && !x.stopped) }))
    .filter((c) => c.containers.length);
  const lows = open.filter((c) => !CONFIG_RISK[c.severity]).reduce((k, c) => k + c.containers.length, 0);
  const lowLoad = load(LOW_MAX * (1 - Math.exp(-LOW_STEP * lows)));
  for (const c of open) {
    const each = CONFIG_RISK[c.severity];
    const names = c.containers.map((x) => x.name);
    const reached = names.filter(reaches).length;
    items.config.push({
      label: c.title,
      detail: (names.length === 1 ? names[0] : plural(names.length, 'container'))
        + (c.severity === 'high' && reached ? `, ${names.length > 1 ? `${reached} ` : ''}reachable from the network` : ''),
      severity: c.severity,
      load: each
        ? lessEach(names.map((_, k) => ({ load: load(k < reached ? each * REACH : each) }))).reduce((s, x) => s + x.load, 0)
        : (lowLoad * names.length) / lows,
      // One container: straight to its fix; several: the check, opened.
      to: ['security', 'config', c.check, ...(names.length === 1 ? names : [])],
    });
  }

  const scanned = images.filter(isScanned);
  items.vulns = lessEach(scanned.map((i) => ({
    label: nameOf(i), detail: imageDetail(i), load: load(imageRisk(i)),
    // Nothing to install yet, for any of its critical and high findings.
    noFix: !n(i.fixableCounts?.critical) && !n(i.fixableCounts?.high) && !n(i.fixableCounts?.medium),
    // Patching is offered only when no newer upstream image would fix it instead.
    to: canPatch(i) && !hasUpdate(i) ? ['patch', i.imageId] : ['security', 'vulns', i.imageId],
  })).filter((x) => x.load > 0));

  items.upkeep.push(...lessEach(scanned.filter((i) => i.os?.eosl).map((i) => ({
    label: nameOf(i), detail: `${i.os.family} ${i.os.name} is end of life`,
    load: load(reachable(i.exposure?.level) ? REACHABLE_MIN : EOL_RISK), to: ['security', 'vulns', i.imageId],
  }))));
  const unscanned = images.filter((i) => !isScanned(i));
  if (unscanned.length) {
    items.upkeep.push({
      label: unscanned.length === 1 ? nameOf(unscanned[0]) : plural(unscanned.length, 'image'),
      detail: `not scanned, ${unscanned.length} of ${images.length}`,
      load: load((UNSCANNED_MAX * unscanned.length) / images.length), to: ['security', 'vulns'],
    });
  }
  // Known from the last finished check, also while it is checked again.
  items.upkeep.push(...lessEach(images.filter((i) => i.update?.newerBuild).map((i) => ({
    label: nameOf(i), detail: 'a newer build is waiting', load: load(NEWER_BUILD_RISK), to: ['security', 'updates'],
  }))));

  for (const f of daemon.findings || []) {
    items.daemon.push({ label: f.title, detail: 'Docker daemon', load: load(DAEMON_RISK[f.severity] || DAEMON_RISK.other), to: ['security', 'config'] });
  }

  const percent = (sum) => round1(riskOf(sum) * 100);
  const parts = PARTS.map((p) => {
    const list = items[p.key].sort((a, b) => b.load - a.load);
    return { ...p, load: list.reduce((s, x) => s + x.load, 0), items: list.map((x) => ({ ...x, risk: Math.max(0.1, percent(x.load)) })) };
  });
  const score = Math.round(100 * Math.exp(-parts.reduce((s, p) => s + p.load, 0)));
  const fixFirst = parts
    .flatMap((p) => p.items.map((x) => ({ ...x, part: p.key })))
    .sort((a, b) => b.load - a.load)
    .slice(0, 8);
  const shown = ({ load: _, ...x }) => x;
  return {
    score,
    grade: gradeOf(score),
    parts: parts.map((p) => shown({ ...p, risk: percent(p.load), items: p.items.slice(0, 25).map(shown) })),
    fixFirst: fixFirst.map(shown),
    coverage: {
      images: images.length,
      scanned: scanned.length,
      // Scanned, but so long ago that newer vulnerabilities are missing.
      oldScans: scanned.filter((i) => i.scannedAt && now - i.scannedAt > OLD_SCAN_MS).length,
      updatesChecked: images.filter((i) => i.update?.checkedAt).length,
    },
  };
}

/** One score per day, kept for 120 days, to show a trend. */
export function createScoreHistory({ dataDir, now = Date.now }) {
  const file = dataDir ? path.join(dataDir, 'score-history.json') : null;
  let days = [];
  if (file) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(raw)) days = raw.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d?.date) && Number.isFinite(d.score));
    } catch { /* first start */ }
  }
  const save = () => {
    if (!file) return;
    try {
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(days));
      fs.renameSync(`${file}.tmp`, file);
    } catch { /* read-only volume: history lasts until restart */ }
  };
  return {
    /** Store today's score (the latest of the day wins) and return the history. */
    record(score) {
      const date = new Date(now()).toISOString().slice(0, 10);
      const last = days[days.length - 1];
      if (last?.date === date) {
        if (last.score !== score || last.v !== SCORE_VERSION) { Object.assign(last, { score, v: SCORE_VERSION }); save(); }
      } else {
        days.push({ date, score, v: SCORE_VERSION });
        days = days.slice(-120);
        save();
      }
      return days.slice();
    },
    seed(list) { days = list.slice(-120).map((d) => ({ ...d, v: SCORE_VERSION })); },
  };
}

const versionOf = (d) => d.v || 1;

/** The first day scored the way today is, when earlier days were scored another way; else null. */
export function rescoredOn(history) {
  const v = history.length && versionOf(history[history.length - 1]);
  const first = history.findIndex((d) => versionOf(d) === v);
  return first > 0 ? history[first].date : null;
}

/**
 * The score a week ago (or the oldest one kept), to say "+6 since last week". Only days scored the
 * same way as today count.
 */
export function changeOver(all, days = 7, now = Date.now()) {
  const history = all.filter((d) => versionOf(d) === versionOf(all[all.length - 1]));
  if (history.length < 2) return null;
  const cutoff = new Date(now - days * 86_400_000).toISOString().slice(0, 10);
  const then = [...history].reverse().find((d) => d.date <= cutoff) || history[0];
  const today = history[history.length - 1];
  if (then === today) return null;
  return { from: then.date, delta: today.score - then.score };
}
