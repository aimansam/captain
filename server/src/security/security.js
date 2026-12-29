// Pure configuration checks over `docker inspect` output. No Docker or filesystem access.
import path from 'node:path';

export const SEVERITIES = ['high', 'medium', 'low'];
const RANK = { high: 3, medium: 2, low: 1 };

export const CHECKS = {
  privileged: {
    severity: 'high', title: 'Privileged container',
    why: 'A privileged container has almost the same access as root on the host.',
    fix: 'Remove `privileged: true`. Add only the specific capabilities or devices it needs.',
  },
  'host-pid': {
    severity: 'high', title: 'Shares the host PID namespace',
    why: 'It can see and signal every process on the host.',
    fix: 'Remove `pid: host`.',
  },
  'host-ipc': {
    severity: 'high', title: 'Shares the host IPC namespace',
    why: 'It can read shared memory used by host processes.',
    fix: 'Remove `ipc: host`.',
  },
  'docker-sock': {
    severity: 'high', title: 'Can control Docker through a mount',
    why: 'Whoever controls this container can control Docker and, through it, the whole host. Mounting the socket, or a folder that holds it (`/run`, `/var/run`, `/`), is enough, even read-only.',
    fix: 'Avoid mounting /var/run/docker.sock or a folder that holds it. If it is required, accept the risk with the label `captain.security.ignore=docker-sock`.',
  },
  'raw-device': {
    severity: 'high', title: 'Raw disk or memory device passed in',
    why: 'It can read or change the host\'s disks or memory directly, past every file permission.',
    fix: 'Remove the device, or pass only the one it needs (`/dev/dri`, `/dev/ttyUSB0`...).',
  },
  'sensitive-mount': {
    severity: 'high', title: 'Sensitive host path mounted read-write',
    why: 'A writable bind mount of a system directory lets the container modify the host.',
    fix: 'Mount a narrower path, or make the mount read-only (`:ro`).',
  },
  'dangerous-cap': {
    severity: 'high', title: 'Dangerous Linux capability added',
    why: 'Capabilities such as SYS_ADMIN or NET_ADMIN greatly widen what a compromised container can do.',
    fix: 'Drop the capability, or use `cap_drop: [ALL]` and add back only what is needed.',
  },
  'db-port-exposed': {
    severity: 'high', title: 'Database port published on all interfaces',
    why: 'A database reachable from your whole network (or the internet) is a common way in.',
    fix: 'Bind it to localhost (`127.0.0.1:5432:5432`) or remove the published port and use a Docker network.',
  },
  'docker-api-port': {
    severity: 'high', title: 'Docker API published on all interfaces',
    why: 'Port 2375 is Docker\'s API without a password: whoever reaches it can control what is behind it, usually the whole host.',
    fix: 'Remove the published port. Containers that need it reach it by service name on a Docker network.',
  },
  'host-network': {
    severity: 'medium', title: 'Uses the host network',
    why: 'It bypasses Docker network isolation and can reach services bound to localhost on the host.',
    fix: 'Use a bridge network and publish only the ports you need.',
  },
  unconfined: {
    severity: 'medium', title: 'Security profile disabled',
    why: 'seccomp, AppArmor or the protected system paths are set to unconfined, removing part of Docker\'s default protection.',
    fix: 'Remove `seccomp=unconfined`, `apparmor=unconfined` or `systempaths=unconfined` from `security_opt`.',
  },
  'db-no-password': {
    severity: 'medium', title: 'Database set to allow no password',
    why: 'Anything that can reach it, such as another container on its network, can read and change its data.',
    fix: 'Set a password in the database first, then remove the setting that allows none.',
  },
  'port-all-interfaces': {
    severity: 'medium', title: 'Port published on all interfaces',
    why: 'The service is reachable from every network the host is on.',
    fix: 'Bind to a specific address (`192.168.1.10:8080:80` or `127.0.0.1:...`) if it should not be public.',
  },
  'root-user': {
    severity: 'low', title: 'Runs as root',
    why: 'If the process is compromised, it starts with root privileges inside the container.',
    fix: 'Set `user:` in compose, or use an image that drops privileges.',
  },
  'no-memory-limit': {
    severity: 'low', title: 'No memory limit',
    why: 'A runaway process can use all host memory.',
    fix: 'Set `mem_limit` (or `deploy.resources.limits.memory`).',
  },
  'no-healthcheck': {
    severity: 'low', title: 'No healthcheck',
    why: 'Docker cannot tell when the service is unhealthy, so it will not be restarted or flagged.',
    fix: 'Add a `healthcheck:` to the service.',
  },
  'latest-tag': {
    severity: 'low', title: 'Image is not pinned (latest or untagged)',
    why: 'Pulls can silently change the running version.',
    fix: 'Pin a version tag or digest.',
  },
};

export const DB_PORTS = new Set([5432, 3306, 6379, 27017, 9200, 11211, 1433, 5984]);
export const DOCKER_API_PORTS = new Set([2375]);
export const DANGEROUS_CAPS = new Set([
  'SYS_ADMIN', 'ALL', 'SYS_PTRACE', 'NET_ADMIN', 'SYS_MODULE', 'DAC_READ_SEARCH', 'SYS_RAWIO', 'BPF',
]);
export const ALL_INTERFACES = new Set(['', '0.0.0.0', '::']);

export const IGNORE_LABEL = 'captain.security.ignore';

const isRoot = (user = '') => user === '' || /^(0|root)(:|$)/.test(user);

// ---- mounts ----------------------------------------------------------------

// Whole folders that let a container take over the host when it can write to them.
const SENSITIVE_EXACT = new Set([
  '/', '/etc', '/root', '/sys', '/dev', '/var', '/var/lib', '/usr', '/usr/local',
  '/var/lib/docker/volumes',
]);
// The same, and everything below them. Folders where people keep an app's own files (/etc/nginx,
// /root/apps, /usr/share/...) are left out on purpose: flagging those would drown the real ones.
const SENSITIVE_TREES = [
  '/boot', '/proc', '/bin', '/sbin', '/lib', '/lib64', '/sys/kernel', '/sys/firmware',
  '/usr/bin', '/usr/sbin', '/usr/lib', '/usr/lib64', '/usr/local/bin', '/usr/local/sbin', '/usr/local/lib',
  '/var/lib/docker', '/var/lib/containerd', '/var/spool/cron',
  '/etc/sudoers', '/etc/sudoers.d', '/etc/passwd', '/etc/shadow', '/etc/group', '/etc/gshadow',
  '/etc/ssh', '/etc/pam.d', '/etc/security', '/etc/systemd', '/etc/init.d', '/etc/rc.local', '/etc/profile', '/etc/profile.d',
  '/etc/bash.bashrc', '/etc/environment', '/etc/ld.so.preload', '/etc/ld.so.conf', '/etc/ld.so.conf.d',
  '/etc/docker', '/etc/apt', '/etc/udev', '/etc/modprobe.d', '/etc/modules-load.d',
  '/root/.ssh', '/root/.bashrc', '/root/.bash_profile', '/root/.profile', '/root/.docker', '/root/.kube',
];
const under = (p, dir) => p === dir || p.startsWith(`${dir}/`);

export const cleanPath = (p) => {
  const n = path.posix.normalize(String(p || ''));
  return n.length > 1 ? n.replace(/\/+$/, '') : n;
};

/** Whether writing to this host path is enough to take over the host. */
export function isSensitivePath(source) {
  const p = cleanPath(source);
  if (SENSITIVE_EXACT.has(p) || p.startsWith('/etc/cron')) return true;
  if (/(^|\/)\.ssh(\/|$)/.test(p)) return true; // anyone's keys, not only root's
  // One volume's folder is that volume's data, not Docker's own files.
  if (p.startsWith('/var/lib/docker/volumes/')) return false;
  return SENSITIVE_TREES.some((dir) => under(p, dir));
}

const SOCKET = /\/(docker|containerd|podman|crio)\.sock$/;
const SOCKET_FOLDERS = new Set(['/', '/run', '/var/run', '/run/containerd', '/var/run/containerd', '/run/podman', '/var/run/podman']);

/** Whether a user may open a socket that belongs to root and the docker group. */
const mayOpenSocket = (inspect) => {
  const user = inspect.Config?.User || '';
  return isRoot(user) || /:(0|root|docker)$/.test(user) || (inspect.HostConfig?.GroupAdd || []).length > 0;
};

/**
 * Bind mounts that hand over Docker: the socket itself, or a folder that holds it. Read-only makes no
 * difference: that is about files, and the API behind the socket still takes every command. A folder
 * counts only when the container's user could open the socket in it, so an agent that reads `/` as
 * `nobody` isn't flagged; a mounted socket is there to be used, so it always counts.
 */
export function dockerMounts(inspect) {
  return (inspect.Mounts || []).filter((m) => {
    const p = cleanPath(m.Source);
    if (SOCKET.test(p)) return true;
    return m.Type === 'bind' && SOCKET_FOLDERS.has(p) && mayOpenSocket(inspect);
  });
}

export const sensitiveMounts = (inspect) =>
  (inspect.Mounts || []).filter((m) => m.Type === 'bind' && m.RW && isSensitivePath(m.Source));

// ---- devices, ports, databases ---------------------------------------------

const RAW_DEVICE = /^\/dev(\/(sd|hd|vd|xvd|nvme|mmcblk|dm-|md|mapper|disk|mem|kmem|port)[^/]*(\/.*)?)?$/;
// Rules for whole classes of devices (`a *:* rwm`, `c *:* rwm`) or for block devices, which are
// disks unless they are loop (7) or optical (11) ones.
const RAW_RULE = /^(a\b|b\s+(?!7:|11:)|c\s+\*:)/;

export const rawDevices = (hc = {}) => [
  ...(hc.Devices || []).map((d) => cleanPath(d.PathOnHost)).filter((p) => RAW_DEVICE.test(p)),
  ...(hc.DeviceCgroupRules || []).filter((r) => RAW_RULE.test(r)),
];

/** Container ports that can be reached on every address of the host. */
export function openPorts(inspect) {
  const hc = inspect.HostConfig || {};
  const out = [];
  for (const [key, bindings] of Object.entries(hc.PortBindings || {})) {
    const port = Number(key.split('/')[0]);
    for (const b of bindings || []) {
      if (ALL_INTERFACES.has(b.HostIp ?? '')) out.push(port);
    }
  }
  // `docker run -P`: every port the image declares, each on a random host port.
  if (hc.PublishAllPorts) {
    for (const key of Object.keys(inspect.Config?.ExposedPorts || {})) {
      if (!(hc.PortBindings || {})[key]?.length) out.push(Number(key.split('/')[0]));
    }
  }
  return [...new Set(out)];
}

/** Which check a published port belongs to. */
export const portCheck = (port) => (DB_PORTS.has(port) ? 'db-port-exposed'
  : DOCKER_API_PORTS.has(port) ? 'docker-api-port' : 'port-all-interfaces');

// Names of the variables that switch a database's password off; never their neighbours' values.
function noPasswordSettings(env = []) {
  const vars = new Map(env.map((e) => { const i = e.indexOf('='); return i < 0 ? [e, ''] : [e.slice(0, i), e.slice(i + 1)]; }));
  const out = [];
  if (vars.get('POSTGRES_HOST_AUTH_METHOD') === 'trust') out.push('POSTGRES_HOST_AUTH_METHOD');
  // The official images take any value as yes, and use it only when no root password is set.
  const rootPassword = [...vars].some(([k, v]) => v && /^(MYSQL|MARIADB)_(RANDOM_)?ROOT_PASSWORD(_FILE|_HASH)?$/.test(k));
  if (!rootPassword) {
    for (const k of ['MYSQL_ALLOW_EMPTY_PASSWORD', 'MARIADB_ALLOW_EMPTY_PASSWORD', 'MARIADB_ALLOW_EMPTY_ROOT_PASSWORD']) if (vars.get(k)) out.push(k);
  }
  if (/^(yes|true|1)$/i.test(vars.get('ALLOW_EMPTY_PASSWORD') || '')) out.push('ALLOW_EMPTY_PASSWORD');
  return out;
}

// ---- accepted risks --------------------------------------------------------

// These checks can find several things on one container, and accepting one of them says nothing about
// the next: `port-all-interfaces:80` accepts port 80 only. The check's name alone accepts all of it.
export const ITEM_CHECKS = new Set(['sensitive-mount', 'dangerous-cap', 'raw-device', 'db-port-exposed', 'docker-api-port', 'port-all-interfaces']);

// A comma separates entries, and `$`, `#` and spaces mean something in a compose file.
const encodeItem = (v) => String(v).replace(/[^\w./:@+*-]/gu, encodeURIComponent);

/** The label entries that accept these findings of a check, and nothing more. */
export const acceptEntries = (check, items = []) =>
  (ITEM_CHECKS.has(check) && items.length ? items.map((i) => `${check}:${encodeItem(i)}`) : [check]);

export const acceptedEntries = (labels) =>
  String(labels?.[IGNORE_LABEL] || '').split(',').map((s) => s.trim()).filter(Boolean);

/**
 * @param inspect  result of docker.getContainer(id).inspect()
 * @param opts.self true for Captain's own container (its docker.sock mount is expected)
 * @returns findings: [{ check, severity, title, detail, items, accepted, ignored }]. `items` are what
 *   is still open (the ports, paths...), `accepted` those the label accepts; `ignored` when nothing is open.
 */
export function evaluate(inspect, { self = false } = {}) {
  const hc = inspect.HostConfig || {};
  const cfg = inspect.Config || {};
  const found = [];
  const add = (check, items = []) => found.push({ check, items: [...new Set(items.map(String))] });
  const addAny = (check, items) => { if (items.length) add(check, items); };

  if (hc.Privileged) add('privileged');
  if (hc.PidMode === 'host') add('host-pid');
  if (hc.IpcMode === 'host') add('host-ipc');

  addAny('docker-sock', dockerMounts(inspect).map((m) => cleanPath(m.Source)));
  addAny('sensitive-mount', sensitiveMounts(inspect).map((m) => cleanPath(m.Source)));
  addAny('raw-device', rawDevices(hc));
  addAny('dangerous-cap', (hc.CapAdd || []).map((c) => c.replace(/^CAP_/i, '').toUpperCase()).filter((c) => DANGEROUS_CAPS.has(c)));

  if (hc.NetworkMode === 'host') {
    add('host-network');
  } else {
    const ports = openPorts(inspect);
    for (const check of ['db-port-exposed', 'docker-api-port', 'port-all-interfaces']) {
      addAny(check, ports.filter((p) => portCheck(p) === check));
    }
  }

  addAny('unconfined', unconfined(hc));
  addAny('db-no-password', noPasswordSettings(cfg.Env));
  if (isRoot(cfg.User)) add('root-user');
  if (!hc.Memory) add('no-memory-limit');
  if (!cfg.Healthcheck || (cfg.Healthcheck.Test || [])[0] === 'NONE') add('no-healthcheck');

  const image = cfg.Image || '';
  if (!image.includes('@') && !/^sha256:/.test(image) && (!image.split('/').pop().includes(':') || image.endsWith(':latest'))) {
    add('latest-tag', [image]);
  }

  const entries = new Set(acceptedEntries(cfg.Labels));
  if (self) entries.add('docker-sock');

  return found.map(({ check, items }) => {
    const all = entries.has(check);
    const isAccepted = (i) => all || (ITEM_CHECKS.has(check) && entries.has(`${check}:${encodeItem(i)}`));
    const open = items.filter((i) => !isAccepted(i));
    const ignored = all || (items.length > 0 && !open.length);
    const shown = ignored ? items : open;
    return {
      check,
      detail: shown.join(', '),
      severity: CHECKS[check].severity,
      title: CHECKS[check].title,
      items: open,
      accepted: items.filter(isAccepted),
      ignored,
    };
  });
}

/** The parts of Docker's default protection that were switched off, as written in `security_opt`. */
export function unconfined(hc = {}) {
  const opts = (hc.SecurityOpt || []).filter((o) => /^(seccomp|apparmor)[=:]unconfined$/.test(o));
  // Docker turns `systempaths=unconfined` into empty lists. A privileged container has those anyway.
  if (!hc.Privileged && Array.isArray(hc.MaskedPaths) && !hc.MaskedPaths.length) opts.push('systempaths=unconfined');
  return opts;
}

/** Highest severity among findings that were not accepted, or null. */
export function riskOf(findings) {
  let best = null;
  for (const f of findings) {
    if (!f.ignored && (!best || RANK[f.severity] > RANK[best])) best = f.severity;
  }
  return best;
}

/**
 * Build the report from [{ id, name, project, running, findings }]. Only containers that are up
 * count in the summary and in each check's `open`: a stopped one can't be reached or broken into.
 * Its findings are still listed, marked `stopped`, for the day it is started again.
 */
export function buildReport(containers) {
  const summary = { high: 0, medium: 0, low: 0 };
  const byCheck = new Map();

  for (const c of containers) {
    const stopped = c.running === false;
    for (const f of c.findings) {
      if (!f.ignored && !stopped) summary[f.severity] += 1;
      if (!byCheck.has(f.check)) {
        byCheck.set(f.check, { check: f.check, ...CHECKS[f.check], containers: [] });
      }
      byCheck.get(f.check).containers.push({
        id: c.id, name: c.name, detail: f.detail, items: f.items || [], accepted: f.accepted || [], ignored: f.ignored, stopped,
      });
    }
  }

  const checks = [...byCheck.values()]
    .map((c) => ({ ...c, open: c.containers.filter((x) => !x.ignored && !x.stopped).length }))
    .sort((a, b) => RANK[b.severity] - RANK[a.severity] || b.open - a.open);

  return {
    summary,
    checks,
    containers: containers
      .map((c) => ({ id: c.id, name: c.name, project: c.project, stopped: c.running === false, risk: riskOf(c.findings), findings: c.findings }))
      .sort((a, b) => (RANK[b.risk] || 0) - (RANK[a.risk] || 0) || a.name.localeCompare(b.name)),
  };
}

/** Daemon-level findings from `docker info`. */
export function daemonReport(info) {
  const opts = info.SecurityOptions || [];
  const has = (n) => opts.some((o) => o.includes(`name=${n}`));
  const findings = [];
  if (!has('seccomp')) {
    findings.push({
      severity: 'medium', title: 'seccomp is not active on the Docker daemon',
      fix: 'Enable the default seccomp profile in the daemon configuration.',
    });
  }
  // Docker itself says when its API listens on the network without checking who calls.
  for (const w of info.Warnings || []) {
    const m = /API is accessible on (\S+?)[.,]?\s+without (encryption|TLS)/i.exec(w);
    if (!m) continue;
    const local = /^https?:\/\/(127\.|localhost|\[::1\])/i.test(m[1]);
    findings.push({
      severity: local ? 'medium' : 'high',
      title: `The Docker API is open on ${m[1]} without checking who connects`,
      fix: local
        ? 'Any program or host-network container on this machine can control Docker. Remove the `tcp://` address from `hosts` in the daemon configuration.'
        : 'Whoever reaches that address controls this host. Remove the `tcp://` address from `hosts` in the daemon configuration, or require client certificates (`tlsverify`).',
    });
  }
  return {
    version: info.ServerVersion,
    storageDriver: info.Driver,
    cgroup: info.CgroupVersion ? `v${info.CgroupVersion}` : null,
    seccomp: has('seccomp'),
    apparmor: has('apparmor'),
    rootless: has('rootless'),
    userns: has('userns'),
    liveRestore: Boolean(info.LiveRestoreEnabled),
    findings,
  };
}
