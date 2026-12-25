// Adopt into Compose: write a compose file for a project whose compose files are gone (moved or
// deleted on the host), from what its containers run now, so Compose and Captain can manage it
// again. Pure: it gets `docker inspect` output and returns text.
//
// It keeps only what differs from the image's own defaults (command, entrypoint, environment,
// user, working dir, labels, healthcheck), and reuses the project's volumes and networks under
// their existing names: a project volume `<project>_data` becomes `data`, which Compose names
// `<project>_data` again, so the data stays. Environment values go to `.env` and the compose file
// refers to them, so secrets stay out of the compose file and its history.

const COMPOSE_LABEL = /^com\.docker\.compose\./;
const PROJECT_LABEL = 'com.docker.compose.project';
const SERVICE_LABEL = 'com.docker.compose.service';
const DEFAULT_SHM = 64 * 1024 * 1024;

/** A value written as is (a `${NAME}` reference), not escaped. */
class Raw {
  constructor(text) { this.text = text; }
}

const RESERVED = /^(?:true|false|yes|no|on|off|null|y|n|~)$/i;
/** A YAML scalar: plain when that is safe, else a JSON string (valid YAML) with `$` escaped for Compose. */
function scalar(v) {
  if (v instanceof Raw) return JSON.stringify(v.text);
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  const s = String(v).replace(/\$/g, '$$$$');
  const plain = /^[A-Za-z_/.][\w./@+:-]*$/.test(s) && !RESERVED.test(s) && !/:$/.test(s) && !s.includes('://') && s === String(v);
  return plain ? s : JSON.stringify(s);
}
const key = (k) => (/^[A-Za-z_][\w.-]*$/.test(k) && !RESERVED.test(k) ? k : JSON.stringify(k));

/** A small YAML writer for maps, lists and scalars. Empty maps are written as {}. */
export function toYaml(value, indent = 0) {
  const pad = ' '.repeat(indent);
  const lines = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item && typeof item === 'object' && !(item instanceof Raw)) {
        const inner = toYaml(item, indent + 2).split('\n');
        lines.push(`${pad}- ${inner[0].trimStart()}`, ...inner.slice(1));
      } else lines.push(`${pad}- ${scalar(item)}`);
    }
    return lines.join('\n');
  }
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined) continue;
    if (v && typeof v === 'object' && !(v instanceof Raw)) {
      const empty = Array.isArray(v) ? !v.length : !Object.keys(v).length;
      if (empty) lines.push(`${pad}${key(k)}: ${Array.isArray(v) ? '[]' : '{}'}`);
      else lines.push(`${pad}${key(k)}:`, toYaml(v, indent + 2));
    } else lines.push(`${pad}${key(k)}: ${scalar(v)}`);
  }
  return lines.join('\n');
}

/**
 * One `.env` line: single quotes (taken literally by Compose) when the value has no ' or line
 * break, else double quotes when nothing in it would be read specially; null when `.env` can't
 * hold it exactly, so it stays in the compose file.
 */
export function envLine(name, value) {
  if (!/['\n\r]/.test(value)) return `${name}='${value}'`;
  if (!/["\\$`\n\r]/.test(value)) return `${name}="${value}"`;
  return null;
}

const splitEnv = (list = []) => {
  const out = new Map();
  for (const e of list || []) {
    const i = e.indexOf('=');
    if (i > 0) out.set(e.slice(0, i), e.slice(i + 1));
  }
  return out;
};
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const envName = (s) => s.toUpperCase().replace(/[^A-Z0-9_]/g, '_').replace(/^(\d)/, '_$1');

/** The name Docker gives a container of this project and service, so container_name is only kept when it differs. */
const defaultName = (project, service, n) => new RegExp(`^${esc(project)}[-_]${esc(service)}[-_]\\d+$`).test(n);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function ports(hostConfig = {}) {
  const out = [];
  for (const [spec, binds] of Object.entries(hostConfig.PortBindings || {})) {
    const [port, proto = 'tcp'] = spec.split('/');
    const suffix = proto === 'tcp' ? '' : `/${proto}`;
    for (const b of binds || [{}]) {
      const ip = b?.HostIp && !['0.0.0.0', '::'].includes(b.HostIp) ? `${b.HostIp.includes(':') ? `[${b.HostIp}]` : b.HostIp}:` : '';
      const entry = `${b?.HostPort ? `${ip}${b.HostPort}:` : ip ? `${ip}:` : ''}${port}${suffix}`;
      if (!out.includes(entry)) out.push(entry);
    }
  }
  return out;
}

const bytes = (n) => (n % (1024 ** 3) === 0 ? `${n / 1024 ** 3}g` : n % (1024 ** 2) === 0 ? `${n / 1024 ** 2}m` : `${n}b`);
const durations = (ns) => (ns ? `${Math.round(ns / 1e6)}ms` : undefined);

/**
 * The compose file and `.env` for a project, from its containers' `docker inspect` output.
 *   containers: inspect results of every container of the project
 *   images: { [imageId]: image inspect } for the images they run
 *   volumes, networks: { [name]: { labels } } for the named volumes and networks they use
 * Returns { compose, env, notes, services: [{ name, containers }] }.
 */
export function adoptCompose({ project, containers = [], images = {}, volumes = {}, networks = {} }) {
  const notes = [];
  const byService = new Map();
  for (const c of containers) {
    const service = c.Config?.Labels?.[SERVICE_LABEL] || (c.Name || '').replace(/^\//, '');
    if (!byService.has(service)) byService.set(service, []);
    byService.get(service).push(c);
  }
  const idToService = new Map();
  for (const [service, list] of byService) for (const c of list) idToService.set(c.Id, service);

  const envValues = new Map(); // env name -> value, shared between services when the value is the same
  const envOwners = new Map(); // key -> { value, services }, to know which keys can be shared
  for (const [service, list] of byService) {
    const c = list[0];
    const image = images[c.Image] || {};
    const base = splitEnv(image.Config?.Env);
    for (const [k, v] of splitEnv(c.Config?.Env)) {
      if (base.get(k) === v) continue;
      const o = envOwners.get(k);
      if (!o) envOwners.set(k, { value: v, services: [service], mixed: false });
      else { o.services.push(service); if (o.value !== v) o.mixed = true; }
    }
  }

  const topVolumes = {};
  const topNetworks = {};
  const services = {};
  const inlineEnv = [];
  for (const [service, list] of [...byService].sort(([a], [b]) => a.localeCompare(b))) {
    const c = list[0];
    const cfg = c.Config || {};
    const host = c.HostConfig || {};
    const image = images[c.Image] || {};
    const icfg = image.Config || {};
    const s = {};
    s.image = cfg.Image && !cfg.Image.startsWith('sha256:') ? cfg.Image : (image.RepoTags?.[0] || c.Image);
    if (s.image === c.Image) notes.push(`${service}: the image has no name, only its ID; tag it and put the name in the file.`);
    // Built by Compose from source (`build:`): there is nothing to pull, and no source to build from.
    if (image.Config?.Labels?.[PROJECT_LABEL]) {
      s.pull_policy = 'never';
      notes.push(`${service}: ${s.image} was built on this host from source that isn't here any more, so the file uses the image as it is (pull_policy: never). If you get the source back, add its build: section again.`);
    }
    const name = (c.Name || '').replace(/^\//, '');
    if (list.length === 1 && name && !defaultName(project, service, name)) s.container_name = name;
    if (list.length > 1) s.scale = list.length;
    if (cfg.Entrypoint && !same(cfg.Entrypoint, icfg.Entrypoint)) s.entrypoint = cfg.Entrypoint;
    if (cfg.Cmd && !same(cfg.Cmd, icfg.Cmd)) s.command = cfg.Cmd;
    if (cfg.User && cfg.User !== (icfg.User || '')) s.user = cfg.User;
    if (cfg.WorkingDir && cfg.WorkingDir !== (icfg.WorkingDir || '')) s.working_dir = cfg.WorkingDir;
    if (cfg.Hostname && !c.Id?.startsWith(cfg.Hostname) && cfg.Hostname !== service) s.hostname = cfg.Hostname;
    if (cfg.Tty) s.tty = true;
    if (cfg.OpenStdin) s.stdin_open = true;
    if (cfg.StopSignal && cfg.StopSignal !== (icfg.StopSignal || 'SIGTERM')) s.stop_signal = cfg.StopSignal;

    const base = splitEnv(icfg.Env);
    const environment = {};
    for (const [k, v] of [...splitEnv(cfg.Env)].sort(([a], [b]) => a.localeCompare(b))) {
      if (base.get(k) === v) continue;
      const o = envOwners.get(k);
      let n = o.mixed || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) ? envName(`${service}_${k}`) : k;
      while (envValues.has(n) && envValues.get(n) !== v) n = `${n}_`;
      const line = envLine(n, v);
      if (!line) { environment[k] = v; inlineEnv.push(`${service}: ${k}`); continue; }
      envValues.set(n, v);
      environment[k] = new Raw(`\${${n}}`);
    }
    if (Object.keys(environment).length) s.environment = environment;

    const p = ports(host);
    if (p.length) s.ports = p;

    const vols = [];
    const tmpfs = [];
    for (const m of c.Mounts || []) {
      const ro = m.RW === false ? ':ro' : '';
      if (m.Type === 'bind') vols.push(`${m.Source}:${m.Destination}${ro}`);
      else if (m.Type === 'tmpfs') tmpfs.push(m.Destination);
      else if (m.Type === 'volume' && m.Name) {
        if (/^[0-9a-f]{64}$/.test(m.Name)) continue; // anonymous: Compose keeps it when it recreates the container
        const ours = volumes[m.Name]?.labels?.[PROJECT_LABEL] === project && m.Name.startsWith(`${project}_`);
        const k = ours ? m.Name.slice(project.length + 1) : m.Name.replace(/[^\w.-]/g, '_');
        if (!topVolumes[k]) topVolumes[k] = ours ? {} : { external: true, name: m.Name };
        vols.push(`${k}:${m.Destination}${ro}`);
      }
    }
    for (const t of Object.keys(host.Tmpfs || {})) if (!tmpfs.includes(t)) tmpfs.push(t);
    if (vols.length) s.volumes = vols;
    if (tmpfs.length) s.tmpfs = tmpfs;

    const mode = host.NetworkMode || '';
    if (mode.startsWith('container:')) {
      const id = mode.slice(10);
      const other = [...idToService].find(([cid]) => cid.startsWith(id))?.[1];
      s.network_mode = other ? `service:${other}` : mode;
    } else if (['host', 'none'].includes(mode)) s.network_mode = mode;
    else {
      const nets = Object.entries(c.NetworkSettings?.Networks || {});
      if (nets.length === 1 && nets[0][0] === 'bridge') s.network_mode = 'bridge';
      else {
        const sn = {};
        for (const [n, info] of nets) {
          if (n === 'bridge') { notes.push(`${service}: also on Docker's default bridge network, which Compose can't join next to other networks; left out.`); continue; }
          const ours = n.startsWith(`${project}_`) && (networks[n]?.labels?.[PROJECT_LABEL] === project || n === `${project}_default`);
          const k = ours ? n.slice(project.length + 1) : n.replace(/[^\w.-]/g, '_');
          if (k !== 'default' || !ours) topNetworks[k] = topNetworks[k] || (ours ? {} : { external: true, name: n });
          const opts = {};
          const ip = info?.IPAMConfig?.IPv4Address;
          if (ip) opts.ipv4_address = ip;
          const aliases = (info?.Aliases || []).filter((a) => a !== service && a !== name && !c.Id?.startsWith(a));
          if (aliases.length) opts.aliases = aliases;
          sn[k] = opts;
        }
        const keys = Object.keys(sn);
        const plain = keys.every((k) => !Object.keys(sn[k]).length);
        if (keys.length && !(keys.length === 1 && keys[0] === 'default' && plain)) s.networks = plain ? keys : sn;
      }
    }

    const deps = (cfg.Labels?.['com.docker.compose.depends_on'] || '').split(',').map((d) => d.split(':')[0]).filter((d) => d && byService.has(d));
    if (deps.length) s.depends_on = deps;

    const policy = host.RestartPolicy || {};
    if (policy.Name && policy.Name !== 'no') {
      s.restart = policy.Name === 'on-failure' && policy.MaximumRetryCount ? `on-failure:${policy.MaximumRetryCount}` : policy.Name;
    }
    if (host.Privileged) s.privileged = true;
    if (host.ReadonlyRootfs) s.read_only = true;
    if (host.Init) s.init = true;
    if (host.CapAdd?.length) s.cap_add = host.CapAdd;
    if (host.CapDrop?.length) s.cap_drop = host.CapDrop;
    if (host.SecurityOpt?.length) s.security_opt = host.SecurityOpt;
    if (host.Devices?.length) s.devices = host.Devices.map((d) => `${d.PathOnHost}:${d.PathInContainer}${d.CgroupPermissions && d.CgroupPermissions !== 'rwm' ? `:${d.CgroupPermissions}` : ''}`);
    if (host.ExtraHosts?.length) s.extra_hosts = host.ExtraHosts;
    if (host.Dns?.length) s.dns = host.Dns;
    if (host.GroupAdd?.length) s.group_add = host.GroupAdd;
    if (host.ShmSize && host.ShmSize !== DEFAULT_SHM) s.shm_size = bytes(host.ShmSize);
    if (host.Memory) s.mem_limit = bytes(host.Memory);
    if (host.NanoCpus) s.cpus = host.NanoCpus / 1e9;
    if (host.PidsLimit > 0) s.pids_limit = host.PidsLimit;
    if (host.IpcMode && !['private', 'shareable', ''].includes(host.IpcMode)) s.ipc = host.IpcMode;
    if (host.PidMode) s.pid = host.PidMode;
    if (host.Sysctls && Object.keys(host.Sysctls).length) s.sysctls = host.Sysctls;
    if (host.Ulimits?.length) s.ulimits = Object.fromEntries(host.Ulimits.map((u) => [u.Name, u.Soft === u.Hard ? u.Soft : { soft: u.Soft, hard: u.Hard }]));
    const log = host.LogConfig || {};
    if (log.Type && (log.Type !== 'json-file' || Object.keys(log.Config || {}).length)) {
      s.logging = { driver: log.Type, ...(Object.keys(log.Config || {}).length ? { options: log.Config } : {}) };
    }
    const hc = cfg.Healthcheck;
    if (hc && !same(hc, icfg.Healthcheck)) {
      if (hc.Test?.[0] === 'NONE') s.healthcheck = { disable: true };
      else {
        s.healthcheck = {
          test: hc.Test,
          interval: durations(hc.Interval),
          timeout: durations(hc.Timeout),
          retries: hc.Retries || undefined,
          start_period: durations(hc.StartPeriod),
        };
      }
    }
    const ilabels = icfg.Labels || {};
    const labels = Object.fromEntries(Object.entries(cfg.Labels || {}).filter(([k, v]) => !COMPOSE_LABEL.test(k) && ilabels[k] !== v));
    if (Object.keys(labels).length) s.labels = labels;
    services[service] = s;
  }

  if (inlineEnv.length) {
    notes.push(`Kept in the compose file, since .env can't hold their value exactly: ${inlineEnv.join(', ')}.`);
  }
  const doc = { services };
  if (Object.keys(topVolumes).length) doc.volumes = topVolumes;
  if (Object.keys(topNetworks).length) doc.networks = topNetworks;
  const head = `# Written by Captain from what ${project}'s containers run, after its compose files went missing.\n# Review it: Compose recreates the containers from this file.\n`;
  const env = [...envValues].map(([n, v]) => envLine(n, v)).join('\n');
  return {
    compose: `${head}${toYaml(doc)}\n`,
    env: env ? `# ${project}'s environment, from its containers. Keep this file private.\n${env}\n` : '',
    notes,
    services: [...byService].map(([n, list]) => ({ name: n, containers: list.map((c) => (c.Name || '').replace(/^\//, '')) })),
  };
}
