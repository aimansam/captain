import fs from 'node:fs';
import path from 'node:path';

// Exposure, fix-first priority and the overall security score. Pure functions over what the
// security endpoints already return, so the real and demo backends score the same way.

// How reachable a container is: published on the network, only on the Docker host, through the
// host network (any port it opens), or only to other containers.
export const EXPOSURE_RANK = { internal: 0, local: 1, host: 2, public: 3 };
const WEIGHT = { internal: 0.6, local: 1, host: 1.5, public: 1.5 };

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
 */
export const SCORE_VERSION = 2;

const CONFIG_POINTS = { high: 6, medium: 2, low: 0.25 };
const PARTS = [
  { key: 'config', label: 'Container settings', max: 35 },
  { key: 'vulns', label: 'Vulnerabilities', max: 35 },
  { key: 'upkeep', label: 'Updates and coverage', max: 20 },
  { key: 'daemon', label: 'Docker daemon', max: 10 },
];

export const gradeOf = (s) => (s >= 90 ? 'A' : s >= 75 ? 'B' : s >= 60 ? 'C' : s >= 45 ? 'D' : 'F');

/**
 * An A says there is nothing urgent, which isn't true while a critical vulnerability can be reached
 * from the network, fix or no fix. The score keeps its number, so the trend stays comparable.
 * Returns what holds the grade at B, or null when it wouldn't be an A anyway.
 */
function gradeLimit(score, images) {
  if (gradeOf(score) !== 'A') return null;
  const held = images
    .filter((i) => isScanned(i) && n(i.counts.critical) > 0 && ['public', 'host'].includes(i.exposure?.level))
    .map((i) => ({ imageId: i.imageId, name: nameOf(i), critical: n(i.counts.critical) }))
    .sort((a, b) => b.critical - a.critical || a.name.localeCompare(b.name));
  return held.length ? { grade: 'B', images: held } : null;
}

const round1 = (x) => Math.round(x * 10) / 10;
const nameOf = (i) => i.tags?.[0] || i.ref || i.imageId?.slice(7, 19) || 'image';
const plural = (k, one, many = `${one}s`) => `${k} ${k === 1 ? one : many}`;

/**
 * The overall score: 100 minus points lost in four parts, each capped so one part can't sink
 * everything. Every item says where its points went and links to the page that fixes it.
 *
 * @param o.checks  securityChecks().checks: [{ check, title, severity, containers: [{ name, ignored, stopped }] }]
 * @param o.daemon  securityChecks().daemon: { findings: [{ title, severity }] }
 * @param o.images  securityImages() entries, with exposure
 */
/** Whether copa (system packages) or an app build can patch the image now. */
export const canPatch = (i) => Boolean((i.patch?.available && i.patch?.plan?.ok) || i.patch?.appPlan?.ok);

/** Whether the registry has a newer build, patch or minor version of the image's tag. */
export const hasUpdate = (i) => {
  const u = i.update;
  return Boolean(u?.status === 'done' && u.inRegistry !== false && (u.newerBuild || u.candidates?.patch || u.candidates?.minor));
};

export function computeScore({ checks = [], daemon = {}, images = [], now = Date.now() }) {
  const items = { config: [], vulns: [], upkeep: [], daemon: [] };

  for (const c of checks) {
    // Stopped containers are listed on the page but can't be broken into, so they cost nothing.
    const open = c.containers.filter((x) => !x.ignored && !x.stopped);
    if (!open.length) continue;
    items.config.push({
      label: c.title,
      detail: open.length === 1 ? open[0].name : plural(open.length, 'container'),
      severity: c.severity,
      points: round1(open.length * CONFIG_POINTS[c.severity]),
      // One container: straight to its fix; several: the check, opened.
      to: ['security', 'config', c.check, ...(open.length === 1 ? [open[0].name] : [])],
    });
  }

  for (const i of images) {
    const name = nameOf(i);
    if (isScanned(i)) {
      const f = i.fixableCounts || {};
      const w = WEIGHT[i.exposure?.level || 'internal'];
      const raw = w * (n(f.critical) * 3 + n(f.high) + n(f.medium) * 0.15 + (n(i.counts.critical) - n(f.critical)) * 0.5);
      const points = round1(Math.min(8, raw));
      if (points > 0) {
        const parts = [n(f.critical) && `${f.critical} critical`, n(f.high) && `${f.high} high`].filter(Boolean);
        items.vulns.push({
          label: name,
          detail: `${parts.length ? `${parts.join(', ')} fixable` : 'unfixed critical findings'}${i.exposure?.level === 'public' ? ', reachable from the network' : ''}`,
          points,
          // Patching is offered only when no newer upstream image would fix it instead.
          to: canPatch(i) && !hasUpdate(i) ? ['patch', i.imageId] : ['security', 'vulns', i.imageId],
        });
      }
      if (i.os?.eosl) {
        items.upkeep.push({ label: name, detail: `${i.os.family} ${i.os.name} is end of life`, points: 5, to: ['security', 'vulns', i.imageId] });
      }
    } else {
      items.upkeep.push({ label: name, detail: 'not scanned', points: 1, to: ['security', 'vulns'] });
    }
    // Known from the last finished check, also while it is checked again.
    if (i.update?.newerBuild) {
      items.upkeep.push({ label: name, detail: 'a newer build is waiting', points: 1.5, to: ['security', 'updates'] });
    }
  }

  for (const f of daemon.findings || []) {
    items.daemon.push({ label: f.title, detail: 'Docker daemon', points: f.severity === 'high' ? 10 : 5, to: ['security', 'config'] });
  }

  const parts = PARTS.map((p) => {
    const list = items[p.key].sort((a, b) => b.points - a.points);
    // Diminishing: the first problems in a part cost the most, and a part never takes more than
    // its max, so one messy area can't zero the score on its own.
    const raw = list.reduce((s, x) => s + x.points, 0);
    const lost = p.max * (1 - Math.exp(-raw / (p.max * 1.25)));
    // `weight` says how urgent an item is, compared with any other; `points` is its share of what
    // the part really lost, so the items add up to the part.
    return {
      ...p, lost: round1(lost),
      items: list.map((x) => ({ ...x, weight: x.points, points: Math.max(0.1, round1((x.points / raw) * lost)) })),
    };
  });
  const score = Math.max(0, Math.round(100 - parts.reduce((s, p) => s + p.lost, 0)));
  const limit = gradeLimit(score, images);
  const fixFirst = parts
    .flatMap((p) => p.items.map((x) => ({ ...x, part: p.key })))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 8);
  return {
    score,
    grade: limit?.grade || gradeOf(score),
    gradeLimit: limit,
    parts: parts.map((p) => ({ ...p, items: p.items.slice(0, 25) })),
    fixFirst,
    coverage: {
      images: images.length,
      scanned: images.filter(isScanned).length,
      // Scanned, but so long ago that newer vulnerabilities are missing.
      oldScans: images.filter((i) => isScanned(i) && i.scannedAt && now - i.scannedAt > OLD_SCAN_MS).length,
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
