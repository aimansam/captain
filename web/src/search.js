// The search palette (⌘K or /): one ranked list of pages, containers, compose projects and images.
import { composeHref, href } from './router.js';
import { portMatches } from './ports.js';

// [label, link, words, needs an admin]
export const PAGES = [
  ['Dashboard', href('dashboard'), 'home overview attention health'],
  ['Containers', href('containers'), 'list running stopped'],
  ['Compose projects', href('compose'), 'stacks', true],
  ['New compose project', href('compose', 'new'), 'create stack starter template', true],
  ['Ports', href('ports'), 'open published conflicts'],
  ['Security overview', href('security', 'overview'), 'score grade fix first'],
  ['Vulnerabilities', href('security', 'vulns'), 'cve scan trivy images'],
  ['Updates', href('security', 'updates'), 'newer build version'],
  ['Config checks', href('security', 'config'), 'settings findings privileged socket'],
  ['Changes', href('security', 'changes'), 'review fixed new'],
  ['Patch', href('patch'), 'copa patched stale'],
  ['Resources', href('dashboard', 'resources'), 'cpu memory busiest containers'],
  ['System', href('system'), 'disk docker cleanup'],
  ['Captain version and backup', href('system', 'captain'), 'system update version backup restore'],
  ['Activity', href('system', 'activity'), 'history actions log failed'],
  ['Settings', href('settings'), 'options scan schedule', true],
  ['Users', href('settings', 'users'), 'accounts roles people viewer operator', true],
];

const imageLabel = (i) => i.ref || i.tags?.[0] || String(i.imageId || '').replace(/^sha256:/, '').slice(0, 12);

/** Everything searchable: [{ kind, label, sub, to, words, ports? }]. */
export function buildIndex({ containers = [], projects = [], images = [], admin = true } = {}) {
  return [
    ...PAGES.filter(([, , , needsAdmin]) => admin || !needsAdmin).map(([label, to, words]) => ({ kind: 'page', label, sub: 'page', to, words })),
    ...containers.map((c) => ({
      kind: 'container', label: c.name, to: href('containers', c.name),
      sub: [c.state, c.image, c.project].filter(Boolean).join(' · '),
      words: [c.image, c.project].filter(Boolean).join(' '),
      ports: c.ports || [], internal: c.internal || [],
    })),
    ...projects.map((p) => ({
      kind: 'project', label: p.name, to: composeHref(p.name),
      sub: `compose project · ${p.state}${p.total ? ` ${p.running}/${p.total}` : ''}`, words: p.dir || '',
    })),
    ...images.filter((i) => i.imageId && !i.backup).map((i) => ({
      kind: 'image', label: imageLabel(i), to: href('security', 'vulns', i.imageId),
      sub: `image${i.counts ? ` · ${i.counts.critical || 0} critical, ${i.counts.high || 0} high` : ''}${i.containers?.length ? ` · ${i.containers.join(', ')}` : ''}`,
      words: (i.containers || []).join(' '),
    })),
  ];
}

const KIND_RANK = { container: 4, page: 3, project: 2, image: 1 };

/** How well an item matches the query (0 = not at all). */
export function score(item, q) {
  const label = item.label.toLowerCase();
  if (portMatches(item.ports || [], q, item.internal || [])) return 90;
  if (label === q) return 100;
  if (label.startsWith(q)) return 80;
  if (label.split(/[\s/:._-]+/).some((w) => w.startsWith(q))) return 60;
  if (label.includes(q)) return 45;
  if ((item.words || '').toLowerCase().includes(q)) return 25;
  return 0;
}

/** The best `limit` matches, best first; with no query, every page. */
export function search(items, query, limit = 12) {
  const q = query.trim().toLowerCase();
  if (!q) return items.filter((i) => i.kind === 'page');
  return items
    .map((item) => ({ item, s: score(item, q) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || KIND_RANK[b.item.kind] - KIND_RANK[a.item.kind] || a.item.label.localeCompare(b.item.label))
    .slice(0, limit)
    .map((x) => x.item);
}
