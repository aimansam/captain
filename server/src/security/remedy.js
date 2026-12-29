// Remediation helpers, kept pure (no Docker access): exact compose changes for config findings,
// package upgrade lists and scan-to-scan comparisons for vulnerabilities.
import { ALL_INTERFACES, DANGEROUS_CAPS, DB_PORTS, IGNORE_LABEL, SENSITIVE_PATHS } from './security.js';

const MB = 1024 ** 2;

/*
 * A fix is a list of changes to one service. Each change is either
 *   { remove: [lines], add: [lines] }                      lines directly under the service
 *   { key: 'ports', list: true, remove: [...], add: [...] } items of a list under `key:`
 *   { key: 'healthcheck', remove: [], add: [lines] }       lines of a mapping under `key:`
 * plus the same change as `docker run` flags, for containers not started by compose.
 */

const q = (s) => JSON.stringify(String(s));

// Port mappings as compose writes them, with consecutive ports merged: 25500-25600:25500-25600.
function mappingSpecs(entries) {
  const sorted = [...entries].sort((a, b) => a.proto.localeCompare(b.proto) || a.port - b.port || a.host - b.host);
  const runs = [];
  for (const e of sorted) {
    const last = runs[runs.length - 1];
    if (last && last.proto === e.proto && e.port === last.portEnd + 1 && e.host === last.hostEnd + 1) {
      last.portEnd = e.port;
      last.hostEnd = e.host;
    } else {
      runs.push({ ...e, portEnd: e.port, hostEnd: e.host });
    }
  }
  const range = (a, b) => (a === b ? `${a}` : `${a}-${b}`);
  return runs.map((r) => `${range(r.host, r.hostEnd)}:${range(r.port, r.portEnd)}${r.proto === 'tcp' ? '' : `/${r.proto}`}`);
}

function portItems(inspect, ports) {
  const want = new Set(ports.map(Number));
  const seen = new Set();
  const entries = [];
  for (const [key, bindings] of Object.entries(inspect.HostConfig?.PortBindings || {})) {
    const [port, proto = 'tcp'] = key.split('/');
    if (!want.has(Number(port))) continue;
    for (const b of bindings || []) {
      if (!ALL_INTERFACES.has(b.HostIp ?? '')) continue;
      const host = Number(b.HostPort || port);
      const id = `${host}:${port}/${proto}`;
      if (seen.has(id)) continue; // IPv4 and IPv6 entries of the same binding
      seen.add(id);
      entries.push({ host, port: Number(port), proto });
    }
  }
  return mappingSpecs(entries);
}

// Round a memory size up to a tidy compose value: 256m, 384m, 1g, 1536m, 2g …
export function memLimitFor(usage) {
  const steps = [128, 256, 384, 512, 768, 1024, 1536, 2048, 3072, 4096, 6144, 8192, 12288, 16384];
  const mb = Math.max(128, (usage * 2) / MB);
  const pick = steps.find((s) => s >= mb) ?? Math.ceil(mb / 4096) * 4096;
  return pick % 1024 === 0 ? `${pick / 1024}g` : `${pick}m`;
}

const imageBase = (image = '') => image.split('@')[0].split('/').pop().split(':')[0];

// Healthchecks for well-known images; anything else gets a generic HTTP probe when it exposes a port.
const KNOWN_HEALTH = {
  postgres: ['CMD', 'pg_isready'],
  postgis: ['CMD', 'pg_isready'],
  mysql: ['CMD', 'mysqladmin', 'ping', '-h', '127.0.0.1'],
  mariadb: ['CMD', 'healthcheck.sh', '--connect', '--innodb_initialized'],
  redis: ['CMD', 'redis-cli', 'ping'],
  valkey: ['CMD', 'valkey-cli', 'ping'],
  mongo: ['CMD', 'mongosh', '--quiet', '--eval', "db.adminCommand('ping')"],
  memcached: ['CMD-SHELL', 'echo stats | nc 127.0.0.1 11211 | grep -q pid'],
};

const HTTP_PORTS = [80, 8080, 8000, 3000, 5000, 8081, 8888, 9000];
const HTTPS_PORTS = [443, 8443, 9443];

// The port a healthcheck should probe: a known web port the user reaches (published), then any
// known web port, then the lowest published port, then the lowest declared one.
function probePort(inspect) {
  const published = Object.keys(inspect.HostConfig?.PortBindings || {})
    .filter((k) => !k.endsWith('/udp')).map((k) => Number(k.split('/')[0])).sort((a, b) => a - b);
  const exposed = exposedPorts(inspect);
  for (const list of [published, exposed]) {
    const http = HTTP_PORTS.find((p) => list.includes(p));
    if (http) return { port: http, https: false };
    const https = HTTPS_PORTS.find((p) => list.includes(p));
    if (https) return { port: https, https: true };
  }
  const port = published[0] || exposed[0];
  return port ? { port, https: false } : null;
}

function exposedPorts(inspect) {
  const keys = Object.keys(inspect.Config?.ExposedPorts || {});
  const fromBindings = Object.keys(inspect.HostConfig?.PortBindings || {});
  return [...new Set([...keys, ...fromBindings])]
    .filter((k) => k.endsWith('/tcp') || !k.includes('/'))
    .map((k) => Number(k.split('/')[0]))
    .filter(Boolean)
    .sort((a, b) => a - b);
}

/**
 * The fix for one finding on one container.
 * @param check    check id from security.js
 * @param inspect  `docker inspect` of the container
 * @param ctx.memUsage   current memory use in bytes, when known
 * @param ctx.imageVersion  org.opencontainers.image.version of its image, when set
 * @param ctx.imageLabels   the labels of its image
 * @param ctx.imageDigest   repo@sha256:… of its image, when pulled from a registry
 */
export function configFix(check, inspect, ctx = {}) {
  const cfg = inspect.Config || {};
  const hc = inspect.HostConfig || {};
  const labels = cfg.Labels || {};
  const files = (labels['com.docker.compose.project.config_files'] || '').split(',').filter(Boolean);
  const service = labels['com.docker.compose.service'] || null;
  const base = {
    check,
    container: (inspect.Name || '').replace(/^\//, ''),
    compose: service ? { project: labels['com.docker.compose.project'] || null, service, files } : null,
  };

  // An accepted risk that reads just like the image's own label doesn't count (core/own-labels.js):
  // the comma tells them apart.
  const acceptLabel = (value) => `${IGNORE_LABEL}=${value}${value === ctx.imageLabels?.[IGNORE_LABEL] ? ',' : ''}`;

  const changes = [];
  const run = { remove: [], add: [] };
  let note = '';
  let extra = null;

  switch (check) {
    case 'privileged':
      changes.push({ remove: ['privileged: true'], add: [] });
      run.remove.push('--privileged');
      note = 'If it needs a device, pass only that one (`devices: ["/dev/dri:/dev/dri"]`), and add specific `cap_add` entries for extra powers.';
      break;
    case 'host-pid':
      changes.push({ remove: ['pid: host'], add: [] });
      run.remove.push('--pid host');
      note = 'Monitoring agents that read host processes need this. If that is what it is, accept the risk.';
      break;
    case 'host-ipc':
      changes.push({ remove: ['ipc: host'], add: [] });
      run.remove.push('--ipc host');
      break;
    case 'docker-sock': {
      const m = (inspect.Mounts || []).find((x) => x.Source === '/var/run/docker.sock' || x.Source === '/run/docker.sock');
      const item = `${m?.Source || '/var/run/docker.sock'}:${m?.Destination || '/var/run/docker.sock'}${m && !m.RW ? ':ro' : ''}`;
      changes.push({ key: 'volumes', list: true, remove: [item], add: [] });
      changes.push({ key: 'environment', list: true, remove: [], add: ['DOCKER_HOST=tcp://docker-proxy:2375'] });
      run.remove.push(`-v ${item}`);
      run.add.push('-e DOCKER_HOST=tcp://docker-proxy:2375');
      note = 'Mounting the socket `:ro` does not help: the API still accepts every command. If the app only reads from Docker (dashboards, Traefik, Homepage), give it a proxy that allows just that, as below. If it must manage containers, accept the risk.';
      extra = {
        title: 'Add this service next to it',
        lines: [
          'docker-proxy:',
          '  image: tecnativa/docker-socket-proxy',
          '  restart: unless-stopped',
          '  environment:',
          '    - CONTAINERS=1   # read-only: list and inspect containers',
          '  volumes:',
          '    - /var/run/docker.sock:/var/run/docker.sock:ro',
        ],
      };
      break;
    }
    case 'sensitive-mount': {
      const mounts = (inspect.Mounts || []).filter((m) => m.Type === 'bind' && m.RW && SENSITIVE_PATHS.has(m.Source));
      const items = mounts.map((m) => `${m.Source}:${m.Destination}`);
      changes.push({ key: 'volumes', list: true, remove: items, add: items.map((i) => `${i}:ro`) });
      for (const i of items) { run.remove.push(`-v ${i}`); run.add.push(`-v ${i}:ro`); }
      note = 'If it only reads these files, read-only is enough. Better still, mount just the file or folder it needs.';
      break;
    }
    case 'dangerous-cap': {
      const caps = (hc.CapAdd || []).map((c) => c.replace(/^CAP_/, '').toUpperCase()).filter((c) => DANGEROUS_CAPS.has(c));
      changes.push({ key: 'cap_add', list: true, remove: caps, add: [] });
      for (const c of caps) run.remove.push(`--cap-add ${c}`);
      note = 'VPN clients, DNS/DHCP servers (such as Pi-hole) and network tools really need NET_ADMIN: accept the risk for those. Otherwise remove it, and consider `cap_drop: [ALL]` with only the capabilities it needs added back.';
      break;
    }
    case 'db-port-exposed':
    case 'port-all-interfaces': {
      const published = [...new Set(Object.keys(hc.PortBindings || {}).map((k) => Number(k.split('/')[0])))];
      const ports = published.filter((p) => (check === 'db-port-exposed' ? DB_PORTS.has(p) : !DB_PORTS.has(p)));
      const items = portItems(inspect, ports);
      changes.push({ key: 'ports', list: true, remove: items.map(q), add: items.map((i) => q(`127.0.0.1:${i}`)) });
      for (const i of items) { run.remove.push(`-p ${i}`); run.add.push(`-p 127.0.0.1:${i}`); }
      note = check === 'db-port-exposed'
        ? 'This keeps it reachable from this machine only. If only other containers use it, delete the `ports:` entry instead: they reach it by service name on the compose network.'
        : 'This keeps it reachable from this machine only. If other devices on your network use it, bind to this machine\'s LAN address instead, e.g. `"192.168.1.10:8080:80"`. Your file may write the port differently (long syntax, ranges); change the same entry.';
      break;
    }
    case 'host-network': {
      const ports = exposedPorts(inspect);
      changes.push({ remove: ['network_mode: host'], add: [] });
      const specs = mappingSpecs(ports.map((p) => ({ host: p, port: p, proto: 'tcp' })));
      if (specs.length) changes.push({ key: 'ports', list: true, remove: [], add: specs.map(q) });
      run.remove.push('--network host');
      for (const sp of specs) run.add.push(`-p ${sp}`);
      note = `${ports.length ? 'These are the ports its image declares; publish the ones it actually serves.' : 'Publish the ports it serves.'} DHCP servers and apps that discover devices on your network (mDNS, SSDP) need the host network: accept the risk for those.`;
      break;
    }
    case 'unconfined': {
      const opts = (hc.SecurityOpt || []).filter((o) => /^(seccomp|apparmor)[=:]unconfined$/.test(o));
      changes.push({ key: 'security_opt', list: true, remove: opts, add: [] });
      for (const o of opts) run.remove.push(`--security-opt ${o}`);
      break;
    }
    case 'root-user': {
      const env = cfg.Env || [];
      if (env.some((e) => /^PUID=/.test(e))) {
        note = 'This image starts as root and then switches to the PUID/PGID user by itself, so the check still flags it. If PUID and PGID are set to a normal user, accept the risk.';
        changes.push({ key: 'labels', list: true, remove: [], add: [acceptLabel('root-user')] });
        run.add.push(`--label ${acceptLabel('root-user')}`);
      } else {
        changes.push({ remove: [], add: ['user: "1000:1000"'] });
        run.add.push('--user 1000:1000');
        note = 'Use the user and group that should own its files (`id -u`, `id -g`), and make its volumes writable by them (`chown -R 1000:1000 <folder>`). Some images, such as postgres and nginx, start as root and drop privileges themselves; check the image\'s docs before changing it.';
      }
      break;
    }
    case 'no-memory-limit': {
      const limit = ctx.memUsage ? memLimitFor(ctx.memUsage) : '512m';
      changes.push({ remove: [], add: [`mem_limit: ${limit}`] });
      run.add.push(`--memory ${limit}`);
      note = ctx.memUsage
        ? `It uses about ${Math.round(ctx.memUsage / MB)} MB now; the limit leaves room for twice that. If it reaches the limit, Docker stops it and the restart policy brings it back.`
        : 'It isn\'t running, so its memory use is unknown: adjust the limit to what it needs.';
      break;
    }
    case 'no-healthcheck': {
      const known = KNOWN_HEALTH[imageBase(cfg.Image)];
      const probe = !known && probePort(inspect);
      const url = probe && `${probe.https ? 'https' : 'http'}://127.0.0.1:${probe.port}/`;
      const test = known || (probe && ['CMD-SHELL', probe.https
        ? `wget -q --spider --no-check-certificate ${url} || curl -kfsS -o /dev/null ${url} || exit 1`
        : `wget -q --spider ${url} || curl -fsS -o /dev/null ${url} || exit 1`]);
      if (test) {
        changes.push({ key: 'healthcheck', remove: [], add: [`test: ${JSON.stringify(test)}`, 'interval: 30s', 'timeout: 5s', 'retries: 3'] });
        const cmd = test[0] === 'CMD-SHELL' ? test[1] : test.slice(1).join(' ');
        run.add.push(`--health-cmd ${q(cmd)} --health-interval 30s`);
      }
      note = known
        ? 'Docker then marks it unhealthy when it stops answering.'
        : test
          ? `This checks that port ${probe.port} answers over ${probe.https ? 'HTTPS' : 'HTTP'}; change it if the app serves elsewhere. It needs wget or curl in the image, and if the app has a health URL (often \`/health\`), use that.`
          : 'Add a command that succeeds only when the app works, such as a request to its health URL.';
      break;
    }
    case 'latest-tag': {
      const image = cfg.Image || '';
      const repo = image.split('@')[0].replace(/:[^:/]+$/, '');
      const version = /^v?\d+(\.\d+)*([-.][\w.]+)?$/.test(ctx.imageVersion || '') ? ctx.imageVersion : null;
      const pinned = version ? `${repo}:${version}` : ctx.imageDigest ? `${repo}@${ctx.imageDigest.split('@')[1]}` : null;
      if (pinned) {
        changes.push({ remove: [`image: ${image}`], add: [`image: ${pinned}`] });
        run.remove.push(image);
        run.add.push(pinned);
      }
      note = version
        ? `The image says it is version ${version}; check that tag exists.${ctx.imageDigest ? ` To pin the exact build you run now, use \`${repo}@${ctx.imageDigest.split('@')[1]}\`.` : ''} The Vulnerabilities tab shows when a newer version is out.`
        : pinned
          ? 'This pins the exact build you run now. The Vulnerabilities tab shows when a newer build or version is out.'
          : 'Pick a version tag from the image\'s registry page.';
      break;
    }
    default:
      return null;
  }

  const existing = String(labels[IGNORE_LABEL] || '').split(',').map((s) => s.trim()).filter(Boolean);
  const acceptValue = [...new Set([...existing, check])].join(',');
  return {
    ...base,
    changes: changes.filter((c) => c.remove.length || c.add.length),
    run: run.remove.length || run.add.length ? run : null,
    note,
    extra,
    accept: {
      change: { key: 'labels', list: true, remove: existing.length ? [`${IGNORE_LABEL}=${existing.join(',')}`] : [], add: [acceptLabel(acceptValue)] },
      run: `--label ${acceptLabel(acceptValue)}`,
    },
  };
}

// ---- vulnerabilities ------------------------------------------------------

const SEV_RANK = { CRITICAL: 5, HIGH: 4, MEDIUM: 3, LOW: 2, UNKNOWN: 1 };
const SEV_CODE = { CRITICAL: 'C', HIGH: 'H', MEDIUM: 'M', LOW: 'L', UNKNOWN: 'U' };
const CODE_SEV = Object.fromEntries(Object.entries(SEV_CODE).map(([k, v]) => [v, k]));

/** Compact identity of a finding for scan-to-scan comparison: `CVE|package|severity code`. */
export const vulnKey = (v) => `${v.id}|${v.pkg}|${SEV_CODE[v.severity] || 'U'}`;

// Compare versions the way package managers mostly do: numeric runs as numbers, the rest as text.
export function compareVersions(a = '', b = '') {
  const pa = String(a).split(/(\d+)/).filter(Boolean);
  const pb = String(b).split(/(\d+)/).filter(Boolean);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] ?? '';
    const y = pb[i] ?? '';
    if (x === y) continue;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) return Number(x) - Number(y);
    return x < y ? -1 : 1;
  }
  return 0;
}

const appManager = (type = '') => {
  const t = String(type).toLowerCase();
  if (t.includes('composer')) return 'composer';
  if (t.includes('python') || t === 'pip' || t === 'pipenv' || t === 'poetry') return 'pip';
  if (t.includes('yarn')) return 'yarn';
  if (t.includes('pnpm')) return 'pnpm';
  if (t.includes('npm') || t.includes('node')) return 'npm';
  if (t.includes('bundler') || t.includes('gem') || t.includes('ruby')) return 'gem';
  if (t === 'go' || t === 'golang' || t === 'gobinary' || t === 'gomod') return 'go';
  return null;
};

// The directory holding the dependency manifest, from a Trivy target path.
const appDir = (target, fileRe) => {
  if (!target) return null;
  const m = String(target).match(fileRe);
  if (!m) return null;
  const dir = String(target).slice(0, m.index).replace(/\/+$/, '');
  if (!dir) return '/';
  return dir.startsWith('/') ? dir : `/${dir}`;
};

// `--omit=dev` when the app was installed without its devDependencies (a production image), so
// the upgrade doesn't add them: `npm install <pkg>` installs them by default. Apps that ship their
// devDependencies get no flag, since --omit=dev would remove them.
const omitDev = (dir) => {
  const script = `const fs=require("fs"),d=${JSON.stringify(dir)};let j={};try{j=JSON.parse(fs.readFileSync(d+"/package.json"))}catch(e){}const dev=Object.keys(j.devDependencies||{});if(dev.length&&!dev.some((n)=>fs.existsSync(d+"/node_modules/"+n)))process.stdout.write("--omit=dev")`;
  return `$(node -e '${script}')`;
};

// What may go into an upgrade command. The folder and package names come from files inside the scanned
// image, and the command becomes a line of a Dockerfile and is offered for copying: a folder named
// `app; curl …`, or with a line break in it, would be run.
const SAFE_NAME = /^[A-Za-z0-9@_][A-Za-z0-9@/._-]*$/;
const SAFE_DIR = /^\/[A-Za-z0-9@/._-]*$/;
const SAFE_VERSION = /^[A-Za-z0-9][A-Za-z0-9.+_~-]*$/;
const unsafeUpgrade = (manager, pkg) => ({
  manager, command: null,
  note: `Captain writes no command for ${JSON.stringify(String(pkg))}: its name, version or folder in the image has unusual characters. Update it in the image's source, or use a newer image.`,
});

/**
 * The command that upgrades one app library to its latest version (the minimum that fixes the
 * finding is shown in the package table), for the package manager the finding came from.
 * `command` is null when it can't be done in place (compiled binaries), with `note` saying what
 * to do instead.
 */
export function appUpgrade({ pkg, type = '', target = null, fixedIn = null } = {}) {
  if (!pkg) return null;
  const manager = appManager(type);
  if (manager && manager !== 'go' && !SAFE_NAME.test(pkg)) return unsafeUpgrade(manager, pkg);
  if (manager === 'composer') {
    const dir = appDir(target, /\/?vendor\/composer\/installed\.json$/i);
    if (dir && !SAFE_DIR.test(dir)) return unsafeUpgrade(manager, pkg);
    return { manager, command: `composer update ${pkg} --no-interaction${dir ? ` --working-dir=${dir}` : ''}` };
  }
  if (manager === 'pip') {
    const t = String(target || '');
    const m = /^(?:\/)?(.+?)\/lib\/python\d+(?:\.\d+)?\/site-packages(?:\/|$)/.exec(t);
    const prefix = m ? `/${m[1]}` : null;
    if (prefix && /^[A-Za-z0-9@/._-]+$/.test(prefix) && /^[A-Za-z0-9@/._-]+$/.test(pkg)) {
      // Use the Python environment that owns the vulnerable package when it is a virtualenv/prefix
      // (e.g. /opt/certbot, /lsiopy); fall back to PATH otherwise.
      return { manager, command: `PIP=${prefix}/bin/pip; [ -x "$PIP" ] || PIP=pip; "$PIP" install --no-cache-dir --upgrade ${pkg}` };
    }
    return { manager, command: `pip install --no-cache-dir --upgrade ${pkg}` };
  }
  if (manager === 'npm') {
    const t = String(target || '');
    if (/(^|\/)node_modules\/npm\//.test(t)) {
      return { manager, command: null, note: "Bundled inside npm itself; update npm or use a newer image." };
    }
    if (/(^|\/)node_modules\/\.pnpm\//.test(t) || /(^|\/)\.pnpm\//.test(t)) {
      return { manager, command: null, note: 'Installed in a pnpm tree; update the app with pnpm or use a newer image.' };
    }
    const nm = t.search(/(^|\/)node_modules\//);
    const dir = nm >= 0
      ? (() => {
        const prefix = t.slice(0, nm).replace(/\/+$/, '');
        return prefix ? (prefix.startsWith('/') ? prefix : `/${prefix}`) : '/';
      })()
      : appDir(t, /\/?(package-lock\.json|package\.json)$/i);
    if ((dir && !SAFE_DIR.test(dir)) || (fixedIn && !SAFE_VERSION.test(fixedIn))) return unsafeUpgrade(manager, pkg);
    const nested = (t.match(/node_modules\//g) || []).length >= 2;
    if (nested) {
      const version = fixedIn || 'latest';
      if (!dir) {
        return { manager, command: null, note: `Update ${pkg} to ${version} in the app's nested dependency tree (for example with an npm override).` };
      }
      // If the package is already a direct dependency, override it with "$pkg" (npm's reference
      // to the dependency spec) so npm does not reject the override as conflicting.
      const script = `const fs=require("fs"),p=${JSON.stringify(`${dir}/package.json`)},pkg=${JSON.stringify(pkg)},ver=${JSON.stringify(version)},j=JSON.parse(fs.readFileSync(p));const d=(j.dependencies&&j.dependencies[pkg])||(j.devDependencies&&j.devDependencies[pkg])||(j.optionalDependencies&&j.optionalDependencies[pkg]);j.overrides={...(j.overrides||{}),[pkg]:d?"$"+pkg:ver};fs.writeFileSync(p,JSON.stringify(j,null,2))`;
      return { manager, command: `node -e '${script}' && npm install --prefix ${dir} --no-audit --no-fund --engine-strict ${omitDev(dir)}` };
    }
    const spec = fixedIn ? `${pkg}@${fixedIn}` : `${pkg}@latest`;
    const install = `npm install ${spec} --save-exact --no-audit --no-fund --engine-strict${dir ? ` --prefix ${dir}` : ''}`;
    if (!dir) return { manager, command: install };
    // Clear an existing override/direct-dependency conflict (EOVERRIDE) before installing: a
    // direct dependency uses "$pkg", otherwise the stale override is removed.
    const script = `const fs=require("fs"),p=${JSON.stringify(`${dir}/package.json`)},pkg=${JSON.stringify(pkg)},j=JSON.parse(fs.readFileSync(p));const d=(j.dependencies&&j.dependencies[pkg])||(j.devDependencies&&j.devDependencies[pkg])||(j.optionalDependencies&&j.optionalDependencies[pkg]);if(j.overrides&&Object.prototype.hasOwnProperty.call(j.overrides,pkg)){if(d)j.overrides[pkg]="$"+pkg;else delete j.overrides[pkg];fs.writeFileSync(p,JSON.stringify(j,null,2));}`;
    return { manager, command: `node -e '${script}' && ${install} ${omitDev(dir)}` };
  }
  if (manager === 'yarn') return { manager, command: `yarn add ${pkg}@latest` };
  if (manager === 'pnpm') return { manager, command: `pnpm add ${pkg}@latest` };
  if (manager === 'gem') return { manager, command: `gem update ${pkg}` };
  if (manager === 'go') {
    return { manager, command: null, note: `Go libraries are compiled into the binary: rebuild the app with go get ${pkg}@latest.` };
  }
  return { manager: null, command: null, note: `Update ${pkg} to the latest version with the app's package manager and rebuild.` };
}

// Leading version series (major), ignoring an epoch like `1:1.37.0`.
const series = (v = '') => (String(v).replace(/^\d+:/, '').match(/^[^\d]*(\d+)/) || [])[1] || '';

// FixedVersion can list one fixed version per branch ("1.1.1w, 3.0.12"). Prefer a fix in the
// installed series; otherwise take the smallest step above the installed version.
const fixedFor = (fixed, installed) => {
  const branches = String(fixed).split(/,\s*/).filter(Boolean).sort(compareVersions);
  const newer = branches.filter((b) => compareVersions(b, installed) > 0);
  if (!newer.length) return branches[branches.length - 1] || '';
  return newer.find((b) => series(b) === series(installed)) || newer[0];
};

/**
 * Packages to upgrade, from the findings: for each package with fixes, the fixed version it needs
 * (highest across its findings), how many it fixes and the worst severity. Most important first.
 */
export function packageFixes(vulns = []) {
  const byPkg = new Map();
  for (const v of vulns) {
    if (!v.fixed) continue;
    const fixed = fixedFor(v.fixed, v.installed);
    if (!fixed) continue;
    const kind = v.kind || 'os';
    const key = `${kind}|${v.pkg}|${v.target || ''}`;
    const p = byPkg.get(key) || {
      pkg: v.pkg, kind, type: v.type || '', target: v.target || null,
      installed: v.installed, fixedIn: fixed, count: 0, worst: 'UNKNOWN', ids: [],
      severities: { critical: 0, high: 0, medium: 0, low: 0, unknown: 0 },
    };
    if (compareVersions(fixed, p.fixedIn) > 0) p.fixedIn = fixed;
    if (SEV_RANK[v.severity] > SEV_RANK[p.worst]) p.worst = v.severity;
    p.severities[String(v.severity || 'UNKNOWN').toLowerCase()] += 1;
    p.count += 1;
    if (p.ids.length < 5) p.ids.push(v.id);
    byPkg.set(key, p);
  }
  const list = [...byPkg.values()];
  for (const p of list) if (p.kind === 'app') p.upgrade = appUpgrade(p);
  return list.sort((a, b) => SEV_RANK[b.worst] - SEV_RANK[a.worst] || b.count - a.count);
}

const tally = (keys) => {
  const t = { critical: 0, high: 0, medium: 0, low: 0, unknown: 0 };
  for (const k of keys) t[(CODE_SEV[k.slice(-1)] || 'UNKNOWN').toLowerCase()] += 1;
  return t;
};

const sample = (keys, n = 20) => keys
  .map((k) => { const [id, pkg, s] = k.split('|'); return { id, pkg, severity: CODE_SEV[s] || 'UNKNOWN' }; })
  .sort((a, b) => SEV_RANK[b.severity] - SEV_RANK[a.severity])
  .slice(0, n);

/** What changed between two scans (lists of vulnKey). Severity changes count as the same finding. */
export function diffScans(before = [], after = []) {
  const id = (k) => k.slice(0, k.lastIndexOf('|'));
  const a = new Set(before.map(id));
  const b = new Set(after.map(id));
  const fixed = before.filter((k) => !b.has(id(k)));
  const added = after.filter((k) => !a.has(id(k)));
  return {
    fixed: { total: fixed.length, ...tally(fixed), sample: sample(fixed) },
    added: { total: added.length, ...tally(added), sample: sample(added) },
    remaining: after.length - added.length,
  };
}
