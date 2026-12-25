import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { explainFailure } from '../core/jobError.js';

const NAME_RE = /^[a-z0-9][a-z0-9_-]*$/;
const MAX_OUTPUT = 200_000;
const MAX_JOBS = 20;
const TIMEOUT_MS = 30 * 60 * 1000;

const jobs = new Map();
let jobsFile = null;

// Saved when a job starts and ends (not on every output line), so the result of a rebuild survives a
// restart of Captain. Without a data directory (tests, dev) jobs stay in memory only.
function persist() {
  if (!jobsFile) return;
  try {
    fs.mkdirSync(path.dirname(jobsFile), { recursive: true });
    fs.writeFileSync(`${jobsFile}.tmp`, JSON.stringify([...jobs.values()]));
    fs.renameSync(`${jobsFile}.tmp`, jobsFile);
  } catch { /* read-only or missing volume: jobs stay in memory */ }
}

export function configureJobs({ dataDir } = {}) {
  jobsFile = dataDir ? path.join(dataDir, 'rebuild-jobs.json') : null;
  if (!jobsFile) return;
  try {
    for (const j of JSON.parse(fs.readFileSync(jobsFile, 'utf8'))) {
      if (!j?.id || jobs.has(j.id)) continue;
      if (j.status === 'running') {
        // Captain stopped mid-rebuild, which also killed the compose process.
        Object.assign(j, {
          status: 'interrupted', endedAt: j.endedAt ?? Date.now(),
          output: `${j.output || ''}\n[interrupted: Captain restarted during the rebuild]\n`,
        });
      }
      jobs.set(j.id, j);
    }
    while (jobs.size > MAX_JOBS) jobs.delete(jobs.keys().next().value);
  } catch { /* no saved jobs yet */ }
}

const err = (status, message) => Object.assign(new Error(message), { status });

export const validProjectName = (name) => NAME_RE.test(name);

// A project adopted into the stacks folder whose containers still name their old, missing folder
// (Compose kept them as they were): (project) -> spec | null, set by the real backend.
let adoptedSpec = null;
export const setAdoptedSpec = (fn) => { adoptedSpec = fn; };

// Compose records where a project was started from in container labels. When that folder is gone
// and the project was adopted into the stacks folder, the adopted copy is the one to use.
export function composeSpec(labels = {}) {
  const spec = labelSpec(labels);
  if (adoptedSpec && !isRebuildable(spec)) {
    const adopted = adoptedSpec(labels['com.docker.compose.project']);
    if (adopted) return adopted;
  }
  return spec;
}

function labelSpec(labels) {
  const dir = labels['com.docker.compose.project.working_dir'];
  const files = (labels['com.docker.compose.project.config_files'] || '').split(',').filter(Boolean);
  if (!dir || !files.length || !path.isAbsolute(dir)) return null;
  if (!files.every((f) => path.isAbsolute(f) && /\.ya?ml$/.test(f))) return null;
  return { dir, files };
}

export const isRebuildable = (spec) =>
  Boolean(spec) && fs.existsSync(spec.dir) && spec.files.every((f) => fs.existsSync(f));

const composeBase = (project, spec) =>
  ['compose', '-p', project, '--project-directory', spec.dir, ...spec.files.flatMap((f) => ['-f', f])];

export function commandsFor(project, spec, { pull = false } = {}) {
  const base = composeBase(project, spec);
  const cmds = [];
  // Pull even services that also have a build section (like MISP): updating should use the
  // registry image, not rebuild source. --ignore-pull-failures keeps local-only tags working.
  // Without --build, `up -d` starts the pulled image and only builds if an image is missing.
  if (pull) cmds.push([...base, 'pull', '--ignore-pull-failures']);
  cmds.push([...base, 'up', '-d', ...(pull ? [] : ['--build'])]);
  return cmds;
}

/** Topologically order compose services by their depends_on declarations. */
export function orderServices(cfg) {
  const services = Object.keys(cfg?.services || {});
  const deps = new Map(services.map((s) => [s, Object.keys(cfg.services[s]?.depends_on || {})]));
  const ordered = [];
  const visiting = new Set();
  const visited = new Set();
  const visit = (s) => {
    if (visited.has(s) || visiting.has(s)) return;
    visiting.add(s);
    for (const d of deps.get(s) || []) if (deps.has(d)) visit(d);
    visiting.delete(s);
    visited.add(s);
    ordered.push(s);
  };
  for (const s of services) visit(s);
  return ordered;
}

async function composeServices(project, spec) {
  const args = [...composeBase(project, spec), 'config', '--format', 'json'];
  const out = await new Promise((resolve) => {
    const child = spawn('docker', args, { env: childEnv() });
    let text = '';
    child.stdout.on('data', (d) => { text += d.toString(); });
    child.on('error', () => resolve(''));
    child.on('close', (code) => resolve(code === 0 ? text : ''));
  });
  try { return orderServices(JSON.parse(out)); } catch { return []; }
}

// Optional one-service-at-a-time rollout (`ROLLOUT_ONE_BY_ONE=true`): pull everything first,
// then recreate services in depends_on order, waiting for each to be healthy before the next.
export async function rolloutCommandsFor(project, spec, { pull = false, waitSec = 120 } = {}) {
  const services = await composeServices(project, spec);
  if (services.length <= 1) return { cmds: commandsFor(project, spec, { pull }), services };
  const base = composeBase(project, spec);
  const cmds = [];
  if (pull) cmds.push([...base, 'pull', '--ignore-pull-failures']);
  for (const service of services) {
    cmds.push([...base, 'up', '-d', '--wait', '--wait-timeout', String(waitSec), '--force-recreate', '--no-deps', service]);
  }
  return { cmds, services };
}

/**
 * Check a proposed version of one compose file with `docker compose config`, without touching the
 * file: the text goes to a temporary file next to it (so `include:`/`extends:` paths still
 * resolve; the system temp folder when the folder isn't writable) and replaces it on the command
 * line. Returns { ok } or { ok: false, error, line } with the temporary name replaced by the real one.
 * A project's `.env` is checked the same way, passed with `--env-file` so its values are
 * interpolated into the compose files.
 */
export async function checkComposeConfig(project, spec, file, content, { timeoutMs = 30_000 } = {}) {
  const isEnv = !spec.files.includes(file) && path.basename(file) === '.env';
  const name = `.${path.basename(file)}.captain-check-${crypto.randomBytes(4).toString('hex')}${isEnv ? '' : '.yml'}`;
  let tmp = path.join(path.dirname(file), name);
  try {
    fs.writeFileSync(tmp, content, { mode: 0o600 });
  } catch {
    tmp = path.join(os.tmpdir(), name);
    fs.writeFileSync(tmp, content, { mode: 0o600 });
  }
  try {
    const files = spec.files.map((f) => (f === file ? tmp : f));
    const args = [
      'compose', '-p', project, '--project-directory', spec.dir, ...(isEnv ? ['--env-file', tmp] : []),
      ...files.flatMap((f) => ['-f', f]), 'config', '-q',
    ];
    const { code, output } = await runCapture('docker', args, { timeoutMs });
    const clean = output.split(tmp).join(file).trim();
    if (code === 0) return { ok: true, warnings: clean ? clean.split('\n').slice(0, 10) : [] };
    const line = /line (\d+)/i.exec(clean)?.[1];
    return { ok: false, error: clean.slice(0, 2000) || `docker compose config exited with ${code}`, line: line ? Number(line) : null };
  } finally {
    try { fs.unlinkSync(tmp); } catch { /* already gone */ }
  }
}

/** Run a command to the end (with Captain's minimal environment) and return its exit code and output. */
export function runCapture(bin, args, { timeoutMs = 120_000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (d) => { text += d.toString(); });
    child.stderr.on('data', (d) => { text += d.toString(); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: 127, output: e.message }); });
    child.on('close', (c) => { clearTimeout(timer); resolve({ code: c ?? 1, output: text }); });
  });
}

/** `docker compose down` for a project (and its volumes when asked), run to the end. */
export async function composeDown(project, spec, { volumes = false } = {}) {
  const args = [...composeBase(project, spec), 'down', '--remove-orphans', ...(volumes ? ['--volumes'] : [])];
  const { code, output } = await runCapture('docker', args, { timeoutMs: 5 * 60_000 });
  return { ok: code === 0, output: `$ docker ${args.map(quote).join(' ')}\n${output}`.slice(-20_000) };
}

// Recreate specific services after an image tag was repointed (e.g. to a patched copy).
export const recreateCommand = (project, spec, services = []) =>
  [...composeBase(project, spec), 'up', '-d', '--force-recreate', ...services];

// Child processes get a minimal environment so Captain's own secrets never reach a build.
const childEnv = () => {
  const env = {
    PATH: process.env.PATH,
    HOME: '/tmp',
    DOCKER_HOST: `unix://${process.env.DOCKER_SOCKET || '/var/run/docker.sock'}`,
    NO_COLOR: '1',
    COMPOSE_ANSI: 'never',
    COMPOSE_PROGRESS: 'plain',
  };
  // Opt-in registry auth for compose/copa: a read-only directory containing config.json.
  const cfg = String(process.env.DOCKER_CONFIG || '');
  if (/^\/[^\0\r\n]+$/.test(cfg)) env.DOCKER_CONFIG = cfg;
  return env;
};

const quote = (a) => (/[\s"']/.test(a) ? JSON.stringify(a) : a);

function run(bin, args, append) {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { env: childEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => {
      append('\n[timed out after 30 minutes, stopping]\n');
      child.kill('SIGKILL');
    }, TIMEOUT_MS);
    child.stdout.on('data', (d) => append(d.toString()));
    child.stderr.on('data', (d) => append(d.toString()));
    child.on('error', (e) => {
      clearTimeout(timer);
      append(`failed to start ${bin}: ${e.message}\n`);
      resolve(127);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve(code ?? 1);
    });
  });
}

export function startJob(project, cmds, { bin = 'docker', onFinish = null } = {}) {
  if ([...jobs.values()].some((j) => j.project === project && j.status === 'running')) {
    throw err(409, `a rebuild of "${project}" is already running`);
  }
  const job = {
    id: crypto.randomUUID(), project, status: 'running', exitCode: null,
    output: '', step: 0, steps: cmds.length, startedAt: Date.now(), endedAt: null,
  };
  jobs.set(job.id, job);
  while (jobs.size > MAX_JOBS) jobs.delete(jobs.keys().next().value);
  persist();

  const append = (s) => { job.output = (job.output + s).slice(-MAX_OUTPUT); };
  (async () => {
    for (const [i, args] of cmds.entries()) {
      job.step = i + 1;
      append(`$ ${bin} ${args.map(quote).join(' ')}\n`);
      const code = await run(bin, args, append);
      if (code !== 0) {
        append(`\n[exited with code ${code}]\n`);
        Object.assign(job, {
          status: 'failed', exitCode: code, endedAt: Date.now(),
          errorSummary: explainFailure(job.output, { action: bin === 'copa' ? 'Patch' : 'Job', fallback: 'Check the output above.' }),
        });
        persist();
        try { onFinish?.({ ...job }); } catch { /* action history is best effort */ }
        return;
      }
    }
    Object.assign(job, { status: 'done', exitCode: 0, endedAt: Date.now() });
    persist();
    try { onFinish?.({ ...job }); } catch { /* action history is best effort */ }
  })();
  return { jobId: job.id };
}

export function getJob(id) {
  const job = jobs.get(id);
  if (!job) throw err(404, 'no such job');
  return { ...job };
}
