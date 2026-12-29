import { isIP } from 'node:net';

// Captain's own container settings, the pure parts: the port, the address it listens on, the
// folders of compose projects mounted into it, the stacks folder and whether those are editable.
// They are fixed when the container is created, so changing them means writing Captain's compose
// file and .env and recreating it. Only an install made by scripts/install.sh is changed: this
// writes exactly what install.sh writes (a test runs install.sh to check), so running it again
// later agrees with what Captain did.

export const INSTALL_HEADER = "# Written by Captain's install.sh: settings live in .env, and re-running install.sh rewrites this file.";
export const INSTALL_MARKER = '.captain-install';
export const IMAGE = 'ghcr.io/aimansam/captain';
export const NAME = 'captain';
export const READ_ONLY_REASON = 'Captain is in read-only mode. Reading its container settings takes a short-lived helper container, so they are shown when READ_ONLY is off.';
// The .env keys this changes. Nothing else in .env (the password, the session key) is touched.
export const CONFIG_KEYS = ['PORT', 'BIND', 'STACKS', 'COMPOSE_ROOT', 'COMPOSE_EDIT', 'HTTPS'];

const BAD_PATH = /[,:"\\$]/;

/** A value from .env text as install.sh reads it: the last `KEY=` line, single quotes removed. */
export function envGet(text, key) {
  let value = null;
  for (const line of String(text || '').split('\n')) {
    if (line.startsWith(`${key}=`)) value = line.slice(key.length + 1).replace(/^'(.*)'$/, '$1');
  }
  return value;
}

/** .env text with KEY='VALUE' in place of the first KEY= line (later ones dropped), or appended. */
export function envSet(text, key, value) {
  const lines = String(text || '').split('\n');
  if (lines.length && lines.at(-1) === '') lines.pop();
  const line = `${key}='${value}'`;
  const out = [];
  let done = false;
  for (const l of lines) {
    if (l.startsWith(`${key}=`)) {
      if (!done) out.push(line);
      done = true;
    } else out.push(l);
  }
  if (!done) out.push(line);
  return `${out.join('\n')}\n`;
}

/**
 * The folders to mount, as install.sh picks them: sorted, without Captain's own folder, `/`,
 * folders that aren't there (`exists`), paths that would break the compose file, and folders
 * inside one already listed.
 */
export function mountList(dirs, { selfDir = '', exists = () => true } = {}) {
  const sorted = [...new Set(dirs.filter(Boolean))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const kept = [];
  for (const d of sorted) {
    if (d === selfDir || d === '/' || BAD_PATH.test(d) || !d.startsWith('/') || !exists(d)) continue;
    if (kept.some((k) => d.startsWith(`${k}/`))) continue;
    kept.push(d);
  }
  return kept;
}

/** The docker-compose.yml install.sh writes, character for character. */
export function installCompose({ bind = '', mounts = [], edit = true } = {}) {
  const ports = bind ? '"${BIND}:${PORT:-8787}:8787"' : '"${PORT:-8787}:8787"';
  const mode = edit ? '' : ':ro';
  return [
    INSTALL_HEADER,
    'name: captain',
    'services:',
    '  captain:',
    `    image: ${IMAGE}:\${CAPTAIN_VERSION:-latest}`,
    `    container_name: ${NAME}`,
    '    restart: unless-stopped',
    '    ports:',
    `      - ${ports}`,
    '    environment:',
    '      ADMIN_PASSWORD: ${ADMIN_PASSWORD:-}',
    '      SESSION_SECRET: ${SESSION_SECRET:-}',
    '      SECURE_COOKIE: ${SECURE_COOKIE:-false}',
    '      TRUST_PROXY: ${TRUST_PROXY:-}',
    '      READ_ONLY: ${READ_ONLY:-false}',
    '      COMPOSE_EDIT: ${COMPOSE_EDIT:-false}',
    '      COMPOSE_ROOT: ${COMPOSE_ROOT:-}',
    '      UPDATE_CHECK: ${UPDATE_CHECK:-true}',
    '      TRIVY_DB_REPOSITORY: ${TRIVY_DB_REPOSITORY:-}',
    '      COPA_BUILDKIT_ADDR: ${COPA_BUILDKIT_ADDR:-}',
    "      # Passed on only when set in .env; when it isn't, Captain uses its default.",
    '      HTTPS:',
    '      HTTPS_HOSTS:',
    '      HTTPS_EXTRA_HOSTS:',
    '      HTTPS_CERT_FILE:',
    '      HTTPS_KEY_FILE:',
    '      SCAN_INTERVAL_HOURS:',
    '      IMAGE_UPDATE_CHECK_HOURS:',
    '      MIN_FREE_DISK_MB:',
    '      DEPLOY_HEALTH_CHECK:',
    '      DEPLOY_HEALTH_TIMEOUT_SEC:',
    '      POLICY_REQUIRE_HEALTH_CHECK:',
    '      PATCH_MAX_AGE_DAYS:',
    '      ROLLOUT_ONE_BY_ONE:',
    '      ROLLOUT_WAIT_TIMEOUT_SEC:',
    '      TRIVY_JAVA_DB_REPOSITORY:',
    '      ACTION_HISTORY_MAX:',
    '      ACTION_HISTORY_DAYS:',
    '      NOTIFY_WEBHOOK_URL:',
    '      CAPTAIN_WEBHOOK_TOKEN:',
    '      CAPTAIN_ADMIN_TOKEN:',
    '      CAPTAIN_OPERATOR_TOKEN:',
    '      CAPTAIN_VIEWER_TOKEN:',
    '      CAPTAIN_SSO_HEADER:',
    '      CAPTAIN_SSO_TRUST_PROXY:',
    '      CAPTAIN_SSO_ROLE:',
    '      CAPTAIN_ENVIRONMENTS:',
    '      DOCKER_CONFIG:',
    '    volumes:',
    '      - /var/run/docker.sock:/var/run/docker.sock',
    '      - captain-data:/data',
    ...mounts.map((m) => `      - "${m}:${m}${mode}"`),
    '',
    'volumes:',
    '  captain-data:',
    '',
  ].join('\n');
}

/** The settings as .env has them: { port, bind, stacks: 'auto'|'none'|[dirs], composeRoot, composeEdit, https, readOnly }. */
export function currentConfig(envText) {
  const stacks = envGet(envText, 'STACKS');
  const port = Number(envGet(envText, 'PORT') || 8787);
  return {
    port: Number.isInteger(port) ? port : 8787,
    bind: envGet(envText, 'BIND') || '',
    stacks: stacks === 'auto' ? 'auto' : !stacks ? 'none' : stacks.split(',').filter(Boolean),
    composeRoot: envGet(envText, 'COMPOSE_ROOT') || '',
    composeEdit: envGet(envText, 'COMPOSE_EDIT') === 'true',
    https: envGet(envText, 'HTTPS') === 'true',
    readOnly: envGet(envText, 'READ_ONLY') === 'true',
  };
}

const HOST_NAME = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$|^[0-9A-Fa-f:.]+$/;

/**
 * HTTPS_HOSTS with more names added: the address Captain is bound to, when that's one address of
 * the host, and the one the browser opened Captain at. Junk and loopback names are left out.
 */
export function hostsWith(hosts, ...more) {
  const list = String(hosts || '').split(',').map((h) => h.trim()).filter(Boolean);
  for (const raw of more) {
    const h = String(raw || '').trim().replace(/^\[|\]$/g, '').toLowerCase();
    if (!h || h.length > 253 || !HOST_NAME.test(h) || list.includes(h)) continue;
    if (h === 'localhost' || h.startsWith('127.') || h === '::1' || h === '0.0.0.0' || h === '::') continue;
    list.push(h);
  }
  return list.join(',');
}

const folderProblem = (d, what) => {
  if (typeof d !== 'string' || !d.startsWith('/')) return `${what} needs an absolute path`;
  if (d === '/' || d.endsWith('/')) return `${what} needs a folder other than /, without a trailing slash`;
  if (BAD_PATH.test(d) || /[\r\n\0]/.test(d)) return `${what} can’t contain , : " \\ or $`;
  if (d.length > 500) return `${what} is too long`;
  return null;
};

/** Checked wanted settings -> { config } (missing fields keep the current value), or { error }. */
export function validConfig(body = {}, current) {
  const c = { ...current };
  if ('port' in body) {
    const p = Number(body.port);
    if (!Number.isInteger(p) || p < 1 || p > 65535) return { error: 'The port must be a number from 1 to 65535.' };
    c.port = p;
  }
  if ('bind' in body) {
    const b = String(body.bind ?? '').trim();
    if (b && b !== 'all' && b !== 'localhost' && !isIP(b)) return { error: 'The address must be an IP address of this host, or empty for all of them.' };
    c.bind = b === 'all' ? '' : b === 'localhost' ? '127.0.0.1' : b;
  }
  if ('stacks' in body) {
    const s = body.stacks;
    if (s === 'auto' || s === 'none') c.stacks = s;
    else if (Array.isArray(s) && s.length <= 200) {
      for (const d of s) {
        const problem = folderProblem(d, 'A project folder');
        if (problem) return { error: `${problem}: ${d}` };
      }
      c.stacks = s.length ? [...new Set(s)] : 'none';
    } else return { error: 'stacks must be auto, none or a list of folders' };
  }
  if ('composeRoot' in body) {
    const r = String(body.composeRoot ?? '').trim();
    if (r) {
      const problem = folderProblem(r, 'The stacks folder');
      if (problem) return { error: problem };
    }
    c.composeRoot = r;
  }
  if ('composeEdit' in body) {
    if (typeof body.composeEdit !== 'boolean') return { error: 'composeEdit must be true or false' };
    c.composeEdit = body.composeEdit;
  }
  if ('https' in body) {
    if (typeof body.https !== 'boolean') return { error: 'https must be true or false' };
    c.https = body.https;
  }
  return { config: c };
}

/**
 * The new .env and compose file for wanted settings.
 * @param o.envText      Captain's .env as it is
 * @param o.wanted       from validConfig
 * @param o.detected     folders of this host's compose projects (for stacks 'auto')
 * @param o.selfDir      Captain's own install folder, never mounted into it
 * @param o.exists       (dir) => whether the folder is there on the host
 * @returns { envText, composeText, mounts, changes: [{ key, from, to }], addressChanged }
 */
export function planConfig({ envText, wanted, detected = [], selfDir = '', exists = () => true, browserHost = '' }) {
  const before = currentConfig(envText);
  const values = {
    PORT: String(wanted.port),
    BIND: wanted.bind,
    STACKS: wanted.stacks === 'auto' ? 'auto' : wanted.stacks === 'none' ? '' : wanted.stacks.join(','),
    COMPOSE_ROOT: wanted.composeRoot,
    COMPOSE_EDIT: wanted.composeEdit ? 'true' : 'false',
    HTTPS: wanted.https ? 'true' : 'false',
  };
  // The certificate covers the address Captain is bound to, as install.sh does, and the one the
  // browser has it open at: inside its container Captain can't see the host's addresses.
  const keys = [...CONFIG_KEYS];
  if (wanted.https) {
    values.HTTPS_HOSTS = hostsWith(envGet(envText, 'HTTPS_HOSTS'), wanted.bind, browserHost);
    keys.push('HTTPS_HOSTS');
  }
  let next = envText;
  const changes = [];
  for (const key of keys) {
    const from = envGet(envText, key);
    // Unchanged, or missing and wanted empty or off (install.sh reads a missing key as empty, and
    // Captain a missing HTTPS as off).
    if ((from ?? '') === values[key] || (from == null && key === 'HTTPS' && values[key] === 'false')) continue;
    next = envSet(next, key, values[key]);
    changes.push({ key, from: from ?? '', to: values[key] });
  }
  const folders = [
    ...(wanted.composeRoot ? [wanted.composeRoot] : []),
    ...(wanted.stacks === 'auto' ? detected : wanted.stacks === 'none' ? [] : wanted.stacks),
  ];
  const mounts = mountList(folders, { selfDir, exists });
  const edit = wanted.composeEdit && !before.readOnly;
  return {
    envText: next,
    composeText: installCompose({ bind: wanted.bind, mounts, edit }),
    mounts,
    changes,
    addressChanged: wanted.port !== before.port || wanted.bind !== before.bind || wanted.https !== before.https,
  };
}

/** Whether Captain's compose setup is one install.sh made, which Captain may rewrite. */
export function installedByScript({ composeFiles = [], composeText = null, marker = null, envText = null } = {}) {
  if (composeFiles.length !== 1 || !composeFiles[0].endsWith('/docker-compose.yml')) {
    return { ok: false, reason: 'Captain wasn’t installed with install.sh (its compose setup has other files), so these settings are changed by hand.' };
  }
  if (marker == null || composeText == null || !composeText.startsWith(INSTALL_HEADER)) {
    return { ok: false, reason: 'Captain’s compose file wasn’t written by install.sh, so these settings are changed by hand.' };
  }
  if (envText == null) return { ok: false, reason: 'Captain’s .env is missing, so these settings can’t be changed here.' };
  return { ok: true };
}

// Writes files after checking each still has the hash that was reviewed, keeping a copy of each:
// `sh -c WRITE_SCRIPT captain-write FILE SHA256 BASE64 BACKUP [FILE SHA256 BASE64 BACKUP]...`.
// Nothing is written unless every file matches. Writing into the file keeps its owner and mode.
export const WRITE_SCRIPT = `set -eu
check() {
  while [ $# -ge 4 ]; do
    have=$(sha256sum "$1" | cut -d ' ' -f 1)
    if [ "$have" != "$2" ]; then echo "changed since it was reviewed: $1" >&2; exit 3; fi
    shift 4
  done
}
write() {
  while [ $# -ge 4 ]; do
    cp -p "$1" "$4"
    printf '%s' "$3" | base64 -d > "$1.captain-new"
    cat "$1.captain-new" > "$1"
    rm -f "$1.captain-new"
    shift 4
  done
}
check "$@"
write "$@"
`;

const SAFE_PATH = /^\/[^\0\r\n]*$/;

/** The write command for [{ file, sha256, content, backup }], or throws on a bad value. */
export function writeCommand(items) {
  const args = [];
  for (const { file, sha256, content, backup } of items) {
    if (!SAFE_PATH.test(file) || !SAFE_PATH.test(backup) || !/^[0-9a-f]{64}$/.test(sha256)) throw Object.assign(new Error('bad file'), { status: 400 });
    args.push(file, sha256, Buffer.from(content, 'utf8').toString('base64'), backup);
  }
  return ['sh', '-c', WRITE_SCRIPT, 'captain-write', ...args];
}

// Prints the build contexts of compose projects, one per line, as install.sh's build_contexts finds
// them: `sh -c CONTEXTS_SCRIPT captain-contexts ROOT PROJECT DIR FILES...`, the last three repeated,
// FILES comma-separated. The helper sees the host under ROOT (/host), which is taken off again.
export const CONTEXTS_SCRIPT = `set -f
root=$1; shift
contexts() {
  p=$1; d=$2; fs=$3; set --
  IFS=,; for f in $fs; do set -- "$@" -f "$root$f"; done; unset IFS
  env -i PATH="$PATH" HOME=/tmp docker compose -p "$p" --project-directory "$root$d" "$@" config --format json 2>/dev/null |
    sed -n 's/^ *"context": "\\(\\/[^"\\\\]*\\)",\\{0,1\\}$/\\1/p' |
    while IFS= read -r c; do
      case $c in "$root"/*) printf '%s\\n' "\${c#"$root"}" ;; *) printf '%s\\n' "$c" ;; esac
    done
}
while [ $# -ge 3 ]; do contexts "$1" "$2" "$3"; shift 3; done
exit 0
`;

// Prints the given folders that exist on the host, which the helper sees under /host.
export const DIRS_SCRIPT = `for d in "$@"; do if [ -d "/host$d" ]; then printf '%s\\n' "$d"; fi; done
exit 0
`;

/** The address to open Captain at after a change, from the page's own host. */
export function addressFor({ protocol = 'http:', hostname = 'localhost', bind = '', port = 8787, https = null } = {}) {
  const host = !bind || bind === '0.0.0.0' || bind === '::' ? hostname
    : bind.startsWith('127.') || bind === '::1' ? 'localhost'
      : bind.includes(':') ? `[${bind}]` : bind;
  const scheme = https == null ? protocol : https ? 'https:' : 'http:';
  return `${scheme}//${host}:${port}`;
}
