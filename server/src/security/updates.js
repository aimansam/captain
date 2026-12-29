// Image update checks: is there a newer build of the same tag, or a newer version tag?
// The registry client only reads public metadata (tags) with anonymous tokens.
import { createStateDoc } from '../core/db.js';

const DOCKER_HUB = 'registry-1.docker.io';

/** Split an image reference into registry, repository path, tag and digest. */
export function parseRef(ref = '') {
  let name = ref;
  let digest = null;
  const at = name.indexOf('@');
  if (at !== -1) { digest = name.slice(at + 1); name = name.slice(0, at); }
  let tag = null;
  const colon = name.lastIndexOf(':');
  if (colon > name.lastIndexOf('/')) { tag = name.slice(colon + 1); name = name.slice(0, colon); }
  if (!tag && !digest) tag = 'latest';
  const first = name.split('/')[0];
  const hasRegistry = name.includes('/') && (first.includes('.') || first.includes(':') || first === 'localhost');
  let registry = hasRegistry ? first : 'docker.io';
  let repo = hasRegistry ? name.slice(first.length + 1) : name;
  if (registry === 'docker.io' || registry === 'index.docker.io') {
    registry = DOCKER_HUB;
    if (!repo.includes('/')) repo = `library/${repo}`;
  }
  return { registry, repo, name, tag, digest };
}

/**
 * A version tag: `1.27.3`, `v2.4`, `16-alpine`, `4.0.10.2544-ls255`, `1.25.3-alpine3.18`.
 * The family (prefix, depth and suffix with numbers blanked) says which tags are comparable.
 */
export function parseVersion(tag = '') {
  const m = /^(v?)(\d+(?:\.\d+)*)(.*)$/.exec(tag);
  if (!m) return null;
  const nums = m[2].split('.').map(Number);
  const suffix = m[3];
  if (suffix && !/^[-_.+]/.test(suffix)) return null; // 1abc: not a version
  return {
    tag,
    nums,
    suffixNums: (suffix.match(/\d+/g) || []).map(Number),
    family: `${m[1]}|${nums.length}|${suffix.replace(/\d+/g, '#')}`,
  };
}

const cmpArr = (a, b) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? -1) - (b[i] ?? -1);
    if (d) return d;
  }
  return 0;
};
const cmpVersion = (a, b) => cmpArr(a.nums, b.nums) || cmpArr(a.suffixNums, b.suffixNums);

/**
 * Newer tags of the same family as `current`, the newest at each level:
 * patch (same major and minor, or only the build suffix moved), minor (same major), major.
 */
export function pickCandidates(current, tags = []) {
  const out = {};
  // Offer the floating latest tag as a direct option too (when the image isn't already on it).
  if (current !== 'latest' && tags.includes('latest')) out.latest = 'latest';
  const cur = parseVersion(current);
  if (!cur) return out;
  for (const t of tags) {
    const v = parseVersion(t);
    if (!v || v.family !== cur.family || cmpVersion(v, cur) <= 0) continue;
    const diffAt = v.nums.findIndex((n, i) => n !== cur.nums[i]);
    const level = diffAt === 0 ? 'major' : diffAt === 1 ? 'minor' : 'patch';
    if (!out[level] || cmpVersion(v, parseVersion(out[level])) > 0) out[level] = t;
  }
  return out;
}

async function getJson(url, { fetchImpl, token, timeoutMs }) {
  const res = await fetchImpl(url, {
    headers: { Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'follow',
  });
  return res;
}

/** All tags of a repository, following pagination. Public repositories only (anonymous token). */
export async function listTags({ registry, repo }, { fetchImpl = fetch, maxPages = 10, timeoutMs = 10_000 } = {}) {
  let url = `https://${registry}/v2/${repo}/tags/list?n=1000`;
  let token = null;
  const tags = [];
  for (let page = 0; page < maxPages && url; page++) {
    let res = await getJson(url, { fetchImpl, token, timeoutMs });
    if (res.status === 401 && !token) {
      const challenge = res.headers.get('www-authenticate') || '';
      const p = Object.fromEntries([...challenge.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
      if (!/^bearer/i.test(challenge) || !p.realm?.startsWith('https://')) throw new Error('registry needs a login');
      const t = new URL(p.realm);
      if (p.service) t.searchParams.set('service', p.service);
      t.searchParams.set('scope', `repository:${repo}:pull`);
      const tr = await getJson(t.toString(), { fetchImpl, timeoutMs });
      if (!tr.ok) throw new Error('registry needs a login');
      const body = await tr.json();
      token = body.token || body.access_token;
      res = await getJson(url, { fetchImpl, token, timeoutMs });
    }
    if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ? 'registry needs a login' : `registry answered ${res.status}`);
    const body = await res.json();
    tags.push(...(body.tags || []));
    const next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('link') || '')?.[1];
    url = next ? new URL(next, `https://${registry}`).toString() : null;
    if (url && !url.startsWith(`https://${registry}/`)) url = null; // stay on the same registry
  }
  return tags;
}

/**
 * Runs update checks a few at a time and keeps the results for a while.
 * @param remoteDigest async (ref) => digest of the tag in its registry; rejects with
 *                     statusCode 401/403/404 when the image isn't in a registry it can read.
 */
export function createUpdateChecker({ dataDir = null, remoteDigest, tagLister = listTags, ttlMs = 6 * 3_600_000, concurrency = 4 } = {}) {
  // Kept across restarts: otherwise a restart of Captain would forget the newer builds it knows of.
  const store = createStateDoc(dataDir, 'update-checks', { fallback: null, migrate: false });
  const saved = store.read();
  const results = new Map(Array.isArray(saved) ? saved.filter((r) => Array.isArray(r) && r[1]?.checkedAt) : []); // imageId -> entry
  // An unfinished check is saved as its last result, or not at all when there is none.
  const persist = () => store.write([...results].filter(([, r]) => r.checkedAt)
    .map(([id, r]) => [id, r.status === 'checking' ? { ...r, status: 'done' } : r]));
  const queue = [];
  let active = 0;

  async function work({ imageId, ref, localDigests }) {
    const entry = results.get(imageId);
    const parsed = parseRef(ref);
    try {
      let digest = null;
      let inRegistry = true;
      try {
        digest = await remoteDigest(ref);
      } catch (e) {
        if ([401, 403, 404].includes(e.statusCode)) inRegistry = false;
        else throw e;
      }
      let candidates = {};
      let tagsError = null;
      if (inRegistry && parsed.tag) {
        try {
          candidates = pickCandidates(parsed.tag, await tagLister(parsed));
        } catch (e) {
          tagsError = e.message;
        }
      }
      Object.assign(entry, {
        status: 'done', error: null, checkedAt: Date.now(), inRegistry,
        remoteDigest: digest,
        newerBuild: Boolean(inRegistry && digest && !localDigests.includes(digest)),
        candidates, tagsError,
      });
    } catch (e) {
      Object.assign(entry, { status: 'error', error: e.message, checkedAt: Date.now() });
    }
    persist();
  }

  const pump = () => {
    while (active < concurrency && queue.length) {
      const job = queue.shift();
      active += 1;
      work(job).finally(() => { active -= 1; pump(); });
    }
  };

  return {
    /** Queue a check. `target`: { ref, localDigests }. Returns false when a fresh result exists. */
    check(imageId, target, { force = false } = {}) {
      const cur = results.get(imageId);
      if (cur?.status === 'checking') return false;
      if (!force && cur?.status === 'done' && Date.now() - cur.checkedAt < ttlMs && cur.ref === target.ref) return false;
      // What the last check found stands until this one is done.
      results.set(imageId, { ...(cur?.ref === target.ref ? cur : {}), error: null, status: 'checking', ref: target.ref, tag: parseRef(target.ref).tag });
      queue.push({ imageId, ...target });
      pump();
      return true;
    },
    get: (imageId) => results.get(imageId) || null,
    /** Per-image update-check state for polling progress without listing Docker again. */
    progress() {
      const out = {};
      for (const [id, u] of results) out[id] = u;
      return out;
    },
    busy: () => active > 0 || queue.length > 0,
    idle: async () => { while (active || queue.length) await new Promise((r) => setTimeout(r, 20)); },
    forget(validIds) {
      let gone = false;
      for (const id of results.keys()) if (!validIds.has(id)) gone = results.delete(id) || gone;
      if (gone) persist();
    },
  };
}
