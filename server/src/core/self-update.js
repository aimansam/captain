import { normalizeRef, replaceImage, splitLines } from '../deploy/compose-text.js';

// Updating Captain itself, the pure parts: comparing versions, what pulling Captain's image tag
// would get, the plan for an update, the helper container's script, the compose edit for a pinned
// version, and reading the helper's result. Captain can't recreate its own container (it would
// stop halfway), so a short-lived helper container started from the current image runs
// `docker compose pull` and `up -d` for Captain's project, waits for the new container to be
// healthy, and puts the previous image back if it isn't.

export const RELEASES_API = 'https://api.github.com/repos/aimansam/captain/releases?per_page=30';
export const RELEASES_URL = 'https://github.com/aimansam/captain/releases';
export const HELPER_LABEL = 'captain.self-update';
export const HELPER_NAME = 'captain-self-update';
// How long the helper waits for the new container to report healthy before rolling back.
export const HEALTH_WAIT_SEC = 90;

/** '0.8.3' or 'v0.8.3' -> [0, 8, 3]; null for anything else. */
export function parseVersion(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v ?? '').trim());
  return m ? m.slice(1).map(Number) : null;
}

/** -1, 0 or 1; a version that doesn't parse sorts lowest. */
export function compareVersions(a, b) {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return x ? 1 : y ? -1 : 0;
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  return 0;
}

// Kept in Captain's data: what the newest releases say, so many and at most this long each.
const NOTES_KEPT = 15;
const NOTES_MAX = 8000;

/**
 * GitHub's list of releases -> [{ version, url, at, text }], newest version first. Drafts,
 * pre-releases and tags that aren't a version are left out; `text` is the release's Markdown.
 */
export function readReleases(list) {
  return (Array.isArray(list) ? list : [])
    .filter((r) => r && !r.draft && !r.prerelease && parseVersion(r.tag_name))
    .map((r) => {
      const text = String(r.body || '').replace(/\r\n?/g, '\n').trim();
      return {
        version: String(r.tag_name).trim().replace(/^v/, ''),
        url: typeof r.html_url === 'string' && r.html_url.startsWith('https://github.com/') ? r.html_url : RELEASES_URL,
        at: Date.parse(r.published_at) || null,
        text: text.length > NOTES_MAX ? `${text.slice(0, text.lastIndexOf('\n', NOTES_MAX) + 1 || NOTES_MAX).trim()}\n\n…` : text,
      };
    })
    .sort((a, b) => compareVersions(b.version, a.version))
    .slice(0, NOTES_KEPT);
}

/** The releases an update from `from` to `to` brings, newest first: also the ones skipped. */
export function notesBetween(releases, from, to) {
  if (!parseVersion(from) || !parseVersion(to)) return [];
  return (releases || []).filter((r) => compareVersions(r.version, from) > 0 && compareVersions(r.version, to) <= 0);
}

/** A finished update with what it brought in `notes`; nothing for a failed one or a rebuild. */
export const withNotes = (result, releases) =>
  result && { ...result, notes: result.status === 'updated' ? notesBetween(releases, result.from, result.version || result.to) : [] };

/**
 * What kind of reference Captain runs on, which decides what pulling it again gets:
 * `latest` (every release), `minor` (0.8: that line's patch releases), `exact` (0.8.3: rebuilds of
 * that version only), `digest` (nothing new) or `other` (unknown).
 */
export function refKind(ref) {
  const s = String(ref || '');
  if (!s) return { kind: 'none' };
  if (s.includes('@')) return { kind: 'digest', repo: s.slice(0, s.indexOf('@')), tag: null };
  const slash = s.lastIndexOf('/');
  const colon = s.lastIndexOf(':');
  const repo = colon > slash ? s.slice(0, colon) : s;
  const tag = colon > slash ? s.slice(colon + 1) : 'latest';
  const v = tag.startsWith('v') ? 'v' : '';
  if (tag === 'latest') return { kind: 'latest', repo, tag };
  if (/^v?\d+\.\d+$/.test(tag)) return { kind: 'minor', repo, tag, v };
  if (/^v?\d+\.\d+\.\d+$/.test(tag)) return { kind: 'exact', repo, tag, v };
  return { kind: 'other', repo, tag };
}

/** Whether pulling this tag again would get `version`. */
export function tagCovers(k, version) {
  const p = parseVersion(version);
  if (!p) return false;
  if (k.kind === 'latest') return true;
  if (k.kind === 'minor') return k.tag.replace(/^v/, '') === `${p[0]}.${p[1]}`;
  if (k.kind === 'exact') return compareVersions(k.tag, version) === 0;
  return false;
}

/** The tag to change to so the reference gets `version`, in the same style; null when it can't. */
export function tagFor(k, version) {
  const p = parseVersion(version);
  if (!p) return null;
  if (k.kind === 'minor') return `${k.v}${p[0]}.${p[1]}`;
  if (k.kind === 'exact') return `${k.v}${p.join('.')}`;
  return null;
}

/**
 * What an update would do.
 * @param o.current    Captain's version (CAPTAIN_VERSION), '' for a development build
 * @param o.latest     newest release's version, or null when unknown
 * @param o.newerBuild the registry has a newer build of the tag Captain runs
 * @param o.ref        the image reference Captain's container was created from
 * @param o.compose    { project, dir, files, service } when started with compose, else null
 * @param o.socket     host path of the Docker socket Captain uses, or null
 * @returns { available, newVersion, newerBuild, mode: 'pull'|'edit'|'manual'|'none', reason, edit, commands }
 */
export function planUpdate({ current = '', latest = null, newerBuild = false, ref = '', compose = null, socket = null } = {}) {
  const k = refKind(ref);
  // A development build has no version to compare, so only newer builds of its tag count.
  const newVersion = latest && parseVersion(current) && compareVersions(latest, current) > 0 ? latest : null;
  const base = { available: false, newVersion, newerBuild: Boolean(newerBuild), mode: 'none', reason: '', edit: null, commands: [] };
  if (k.kind === 'none') return { ...base, reason: 'Captain isn’t running in a container it can find, so it can’t update itself.' };

  let mode = 'none';
  let reason = '';
  let edit = null;
  let target = ref;
  if (newVersion && tagCovers(k, newVersion)) mode = 'pull';
  else if (newVersion && (k.kind === 'exact' || k.kind === 'minor')) {
    const tag = tagFor(k, newVersion);
    target = `${k.repo}:${tag}`;
    edit = { from: ref, to: target, tag };
    mode = 'edit';
  } else if (newVersion) {
    mode = 'manual';
    reason = k.kind === 'digest'
      ? 'Captain’s image is pinned by digest, so pulling it again never gets a new version.'
      : `Captain runs the tag \`${k.tag}\`, which Captain can’t match to a release.`;
  } else if (newerBuild && k.kind !== 'digest') mode = 'pull';

  if (mode === 'none') return base;
  if ((mode === 'pull' || mode === 'edit') && !(compose && socket)) {
    reason = !compose
      ? 'Captain wasn’t started with docker compose, so recreating it with the same options is up to you.'
      : 'Captain can’t find the Docker socket it’s using, so it can’t start the helper that swaps it.';
    mode = 'manual';
  }
  const commands = mode === 'manual' ? manualCommands({ ref: target, compose, edit }) : [];
  return { ...base, available: true, mode, reason, edit, commands };
}

function manualCommands({ ref, compose, edit }) {
  if (compose) {
    return [
      ...(edit ? [`# in ${compose.dir}: change ${edit.from} to ${edit.to} (or its CAPTAIN_VERSION in .env)`] : []),
      `cd ${compose.dir}`,
      `docker compose pull ${compose.service}`,
      `docker compose up -d ${compose.service}`,
    ];
  }
  return [`docker pull ${ref}`, '# then remove and re-create the captain container with the same options and the new image'];
}

const SAFE_PATH = /^\/[^\0\r\n]*$/;
const SAFE_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const IMAGE_ID = /^sha256:[0-9a-f]{64}$/;

/** Compose's labels on Captain's container -> { project, dir, files, service }, or null. */
export function composeOf(labels = {}) {
  const project = labels['com.docker.compose.project'];
  const service = labels['com.docker.compose.service'];
  const dir = labels['com.docker.compose.project.working_dir'];
  const files = String(labels['com.docker.compose.project.config_files'] || '').split(',').filter(Boolean);
  if (!SAFE_NAME.test(project || '') || !SAFE_NAME.test(service || '')) return null;
  if (!SAFE_PATH.test(dir || '') || !files.length || !files.every((f) => SAFE_PATH.test(f))) return null;
  return { project, dir, files, service };
}

/** The folders the helper needs: the project folder and every compose file's folder. */
export function helperMounts(compose) {
  const dirs = [compose.dir, ...compose.files.map((f) => f.slice(0, f.lastIndexOf('/')) || '/')];
  return [...new Set(dirs)];
}

// Run by the helper as `sh -c SCRIPT captain-update PROJECT DIR SERVICE OLD_IMAGE FILE...`: values
// arrive as arguments, never inside the script text. Lines starting with [captain-update] are read
// back by Captain; the last `result=` line is the outcome. After a reviewed edit (a pinned version,
// or new container settings), CAPTAIN_RESTORE_FILE and CAPTAIN_RESTORE_FROM (and ..._FILE2 and
// ..._FROM2) name each edited file and its copy: rolling back puts the copies back, so compose
// starts what ran before. Otherwise rolling back points the tag at the previous image again.
// CAPTAIN_MODE=settings recreates Captain with its new settings: nothing is pulled, and the same
// image must still come up healthy (result=applied). Compose runs with a clean environment (see dc).
export const HELPER_SCRIPT = `set -u
p=$1; d=$2; svc=$3; old=$4; shift 4
n=$#; i=0
while [ "$i" -lt "$n" ]; do f=$1; shift; set -- "$@" -f "$f"; i=$((i + 1)); done
mode=\${CAPTAIN_MODE:-update}
say() { echo "[captain-update] $*"; }
# A clean environment, so the project's .env alone sets the compose file's variables: this runs from
# Captain's image, whose CAPTAIN_VERSION would otherwise win over the tag install.sh's .env sets.
dc() { env -i PATH="$PATH" HOME=/tmp docker compose -p "$p" --project-directory "$d" "$@"; }
back() {
  if [ -n "\${CAPTAIN_RESTORE_FROM:-}" ]; then
    cat "$CAPTAIN_RESTORE_FROM" > "$CAPTAIN_RESTORE_FILE"
    if [ -n "\${CAPTAIN_RESTORE_FROM2:-}" ]; then cat "$CAPTAIN_RESTORE_FROM2" > "$CAPTAIN_RESTORE_FILE2"; fi
  elif [ -n "$1" ]; then docker tag "$old" "$1"; fi
}
if [ "$mode" != settings ]; then
  say "pulling $svc"
  if ! dc "$@" pull "$svc"; then say "result=failed pull"; exit 2; fi
fi
say "recreating $svc"
if ! dc "$@" up -d --no-deps "$svc"; then
  say "starting it failed; putting the previous setup back"
  back "$(dc "$@" config --images "$svc" 2>/dev/null | head -n 1)"
  dc "$@" up -d --no-deps --pull never "$svc"
  say "result=rolled-back start"; exit 1
fi
cid=$(dc "$@" ps -q "$svc" | head -n 1)
now=$(docker inspect -f '{{.Image}}' "$cid" 2>/dev/null)
if [ "$mode" != settings ] && [ "$now" = "$old" ]; then say "result=current"; exit 0; fi
i=0; st=""
while [ "$i" -lt ${HEALTH_WAIT_SEC / 3} ]; do
  st=$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid" 2>/dev/null)
  if [ "$st" = healthy ]; then
    if [ "$mode" = settings ]; then say "result=applied"; else say "result=updated"; fi
    exit 0
  fi
  sleep 3; i=$((i + 1))
done
say "the new container stayed $st for ${HEALTH_WAIT_SEC}s; putting the previous setup back"
back "$(docker inspect -f '{{.Config.Image}}' "$cid")"
dc "$@" up -d --no-deps --pull never "$svc"
say "result=rolled-back unhealthy"; exit 1
`;

/** The helper's command, or throws when a value isn't safe to hand over. */
export function helperCommand({ project, dir, files, service }, oldImage) {
  if (!SAFE_NAME.test(project) || !SAFE_NAME.test(service) || !SAFE_PATH.test(dir) || !IMAGE_ID.test(oldImage)
    || !files.length || !files.every((f) => SAFE_PATH.test(f))) {
    throw Object.assign(new Error('Captain’s compose labels or image ID look wrong; not starting the helper.'), { status: 409 });
  }
  return ['sh', '-c', HELPER_SCRIPT, 'captain-update', project, dir, service, oldImage, ...files];
}

// Writes reviewed text over a file, as `sh -c EDIT_SCRIPT captain-edit FILE SHA256 BASE64 BACKUP`:
// only if the file still has the hash that was reviewed, keeping a copy at BACKUP, and keeping the
// file's owner and mode by writing into it rather than replacing it.
export const EDIT_SCRIPT = `set -eu
f=$1; want=$2
have=$(sha256sum "$f" | cut -d ' ' -f 1)
if [ "$have" != "$want" ]; then echo "changed since it was reviewed" >&2; exit 3; fi
cp -p "$f" "$4"
printf '%s' "$3" | base64 -d > "$f.captain-new"
cat "$f.captain-new" > "$f"
rm -f "$f.captain-new"
`;

/** Where the edit keeps the file's previous version: next to it, stamped with the time. */
export function backupPath(file, t = Date.now()) {
  const d = new Date(t);
  const p = (n) => String(n).padStart(2, '0');
  return `${file}.captain-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.bak`;
}

export function editCommand(file, sha256, content, backup = backupPath(file)) {
  if (!SAFE_PATH.test(file) || !SAFE_PATH.test(backup) || !/^[0-9a-f]{64}$/.test(sha256)) throw Object.assign(new Error('bad file'), { status: 400 });
  return ['sh', '-c', EDIT_SCRIPT, 'captain-edit', file, sha256, Buffer.from(content, 'utf8').toString('base64'), backup];
}

// Prints each file as `PATH BASE64` (`PATH -` when missing), as `sh -c READ_SCRIPT captain-read FILE...`.
export const READ_SCRIPT = `for f in "$@"; do
  if [ -f "$f" ]; then printf '%s %s\\n' "$f" "$(base64 < "$f" | tr -d '\\n')"; else printf '%s -\\n' "$f"; fi
done
`;

/** READ_SCRIPT's output -> Map(path -> text, or null when missing). */
export function parseRead(out = '') {
  const files = new Map();
  for (const line of String(out).split('\n')) {
    const at = line.lastIndexOf(' ');
    if (at <= 0) continue;
    const data = line.slice(at + 1);
    files.set(line.slice(0, at), data === '-' ? null : Buffer.from(data, 'base64').toString('utf8'));
  }
  return files;
}

const IMAGE_VAR = /^\s*image\s*:\s*['"]?([^'"\s#]*)\$\{(\w+)(?::?-([^}]*))?\}([^'"\s#]*)/;

/**
 * The reviewed change that points Captain's compose setup at a new tag.
 * @param files  [{ path, text }] Captain's compose files
 * @param env    { path, text } of the project's .env (text '' when missing), or null
 * @param edit   { from, to, tag } from planUpdate
 * @returns { ok, file, before, after, line, summary } or { ok: false, error }
 */
export function proposeImageEdit(files, env, edit) {
  for (const f of files) {
    const r = replaceImage(f.text, edit.from, edit.to);
    if (r.ok) return { ok: true, file: f.path, before: f.text, after: r.content, line: r.line, summary: `image: ${edit.to}` };
  }
  // The install script writes `image: ghcr.io/aimansam/captain:${CAPTAIN_VERSION:-latest}`: the tag
  // lives in .env.
  const repo = normalizeRef(edit.to).replace(/:[^:/]+$/, '');
  for (const f of files) {
    for (const line of splitLines(f.text).lines) {
      const m = IMAGE_VAR.exec(line);
      if (!m || m[4] || !m[1].endsWith(':')) continue;
      if (normalizeRef(`${m[1]}x`).replace(/:x$/, '') !== repo) continue;
      if (!env) return { ok: false, error: `the tag comes from \${${m[2]}}, and the project has no .env Captain can change` };
      const { lines, eol } = splitLines(env.text);
      const re = new RegExp(`^(\\s*(?:export\\s+)?${m[2]}\\s*=\\s*)(['"]?)[^'"\\s#]*\\2(.*)$`);
      let at = lines.findIndex((l) => re.test(l));
      if (at >= 0) lines[at] = lines[at].replace(re, (_all, a, q, rest) => `${a}${q}${edit.tag}${q}${rest}`);
      else {
        if (lines.length && lines.at(-1) === '') lines.pop();
        lines.push(`${m[2]}=${edit.tag}`, '');
        at = lines.length - 2;
      }
      const after = lines.join(eol);
      if (after === env.text) return { ok: false, error: `${m[2]} is already ${edit.tag}` };
      return { ok: true, file: env.path, before: env.text, after, line: at + 1, summary: `${m[2]}=${edit.tag}` };
    }
  }
  return { ok: false, error: `no \`image: ${edit.from}\` line in Captain’s compose files` };
}

/**
 * The helper's outcome from its log: { status: 'updated'|'current'|'applied'|'rolled-back'|'failed',
 * detail, log }. `mode` is 'settings' for new container settings.
 */
export function helperResult(log = '', exitCode = null, mode = 'update') {
  const lines = String(log).split('\n');
  const said = lines.filter((l) => l.includes('[captain-update] ')).map((l) => l.slice(l.indexOf('[captain-update] ') + 17));
  const result = [...said].reverse().find((l) => l.startsWith('result='));
  const [status, why] = (result?.slice(7) || '').split(' ');
  const known = ['updated', 'current', 'applied', 'rolled-back', 'failed'];
  const tail = lines.filter(Boolean).slice(-40).join('\n');
  const what = mode === 'settings' ? 'Captain with the new settings' : 'the new version';
  if (known.includes(status)) {
    const detail = status === 'rolled-back'
      ? (why === 'unhealthy' ? `${what} didn’t become healthy within ${HEALTH_WAIT_SEC}s, so the previous ${mode === 'settings' ? 'settings are' : 'one is'} back` : `${what} didn’t start, so the previous ${mode === 'settings' ? 'settings are' : 'one is'} back`)
      : status === 'failed' ? 'pulling the new image failed; nothing was changed' : '';
    return { status, detail, log: tail };
  }
  return { status: 'failed', detail: exitCode == null ? 'the helper stopped without a result' : `the helper exited with ${exitCode}`, log: tail };
}

/** Local `YYYY-MM-DD` and hour of a time, for the daily automatic update. */
export const dayOf = (t) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Whether the automatic update should run now: switched on, in its hour, not yet tried today. */
export function autoDue({ auto = false, hour = 4, lastAutoDay = null } = {}, now = Date.now()) {
  if (!auto) return false;
  return new Date(now).getHours() === hour && lastAutoDay !== dayOf(now);
}

/** A saved settings object, or the reason it's refused. */
export function validSettings(body = {}) {
  const out = {};
  if ('auto' in body) {
    if (typeof body.auto !== 'boolean') return { error: 'auto must be true or false' };
    out.auto = body.auto;
  }
  if ('hour' in body) {
    if (!Number.isInteger(body.hour) || body.hour < 0 || body.hour > 23) return { error: 'hour must be 0 to 23' };
    out.hour = body.hour;
  }
  return { settings: out };
}
