import crypto from 'node:crypto';
import path from 'node:path';
import { COMPOSE_MAX_BYTES, createFsComposeIo } from './compose-editor.js';
import { isActive } from '../containers/states.js';
import { adoptCompose } from './adopt.js';

// The Compose tab: every compose project Captain can see, new projects in one stacks folder
// (COMPOSE_ROOT), and deleting projects that live there.
//
// Projects come from two places: container labels (anything started with compose, wherever its
// folder is) and the folders of COMPOSE_ROOT that hold a compose file (including ones never
// started). Creating and deleting only ever happen inside COMPOSE_ROOT, and both need editing on
// (COMPOSE_EDIT=true), a writable root and read-only mode off.
//
// Like the editor, everything that touches the outside is injected:
//   io: the editor's io plus listDirs(dir) -> names, mkdir(dir), rename(from, to), remove(dir),
//       realpath(p) -> p, size(dir) -> { files, bytes }
//   listGroups() -> [{ project, spec | null, self, containers: [{ name, state }] }]
//   listVolumes(project) -> [name]
//   validate(project, spec, file, text) -> { ok, error, line }
//   down(project, spec, { volumes }) -> { ok, output }
//   edits: the compose editor (history, blocked reasons)
//   startRebuild(project) -> { jobId }
//   inspectProject(project) -> { containers, images, volumes, networks } (docker inspect output),
//       for Adopt into Compose: a project whose compose files are gone gets a new one, written from
//       what its containers run, in the stacks folder under the same name.
//   hostFiles.check(spec) -> 'present' | 'gone' | null: whether files Captain can't see are still
//       on the host (see host-files.js), so a folder that just isn't mounted isn't offered for adopting.
//   fromHost(dir) -> whether Captain's view of dir is the host's (dir is in a folder mounted at the
//       same path), so a folder it sees, or doesn't see, there says something about the host.

export const COMPOSE_NAMES = ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'];
const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const STAGING = '.captain-new-';

const httpError = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });

export function createComposeProjects({
  io, listGroups, listVolumes, validate, down, edits, startRebuild, locks, actionLog, inspectProject = null, hostFiles = null,
  fromHost = async () => true,
  root = () => process.env.COMPOSE_ROOT || '',
  enabled = () => process.env.COMPOSE_EDIT === 'true',
  readOnly = () => process.env.READ_ONLY === 'true',
  now = Date.now,
}) {
  const composeFileIn = (dir) => COMPOSE_NAMES.map((n) => path.join(dir, n)).find((f) => io.exists(f)) || null;

  /** The stacks folder and whether projects can be created there (with the reason when not). */
  function rootInfo() {
    const dir = String(root() || '').replace(/(.)\/+$/, '$1');
    const info = (reason) => ({ root: dir || null, canCreate: !reason, reason });
    if (!dir) return info('Set COMPOSE_ROOT to a folder for new projects (for example /opt/stacks) and mount it at the same path.');
    if (!path.isAbsolute(dir) || dir === '/') return info('COMPOSE_ROOT must be an absolute folder other than /.');
    if (readOnly()) return info('Captain is in read-only mode.');
    if (!enabled()) return info('Editing is off. Set COMPOSE_EDIT=true to create projects here.');
    if (!io.exists(dir)) return info(`${dir} is not reachable from Captain: mount it at the same path.`);
    if (!io.writable(dir)) return info(`${dir} is mounted read-only. Mount it without :ro to create projects here.`);
    return info(null);
  }

  /** The compose spec of a project folder in COMPOSE_ROOT, or null. */
  function rootSpec(name) {
    const { root: dir } = rootInfo();
    if (!dir || !NAME_RE.test(String(name)) || !io.exists(dir)) return null;
    const projectDir = path.join(dir, name);
    const file = composeFileIn(projectDir);
    return file ? { dir: projectDir, files: [file] } : null;
  }

  function rootProjects() {
    const { root: dir } = rootInfo();
    if (!dir || !io.exists(dir)) return [];
    let names;
    try { names = io.listDirs(dir); } catch { return []; }
    return names.filter((n) => NAME_RE.test(n)).map((n) => ({ project: n, spec: rootSpec(n) })).filter((p) => p.spec);
  }

  const inRoot = (dir) => {
    const { root: r } = rootInfo();
    return Boolean(r && dir && path.dirname(dir) === r);
  };

  const isReachable = (spec) => Boolean(spec && io.exists(spec.dir) && spec.files.every((f) => io.exists(f)));

  /**
   * Where a project's compose files are: 'ok'; 'unrecorded' (its containers don't say); 'gone'
   * (moved or deleted: Captain sees the folder they were in, or Docker says they aren't on the
   * host); 'unmounted' (still on the host, in a folder that isn't mounted in Captain); 'unknown'
   * (Captain can't see the folder and Docker can't say); 'self' (Captain's own files, which an
   * install.sh install doesn't mount: Settings changes them).
   */
  async function fileState(spec, self = false) {
    if (!spec) return 'unrecorded';
    if (isReachable(spec)) return 'ok';
    if (self) return 'self';
    // Seen from a folder mounted from the host: the folder, or the one it was in, is there but the
    // files aren't. Not from Captain's own image, which has an /opt or /home of its own.
    const seen = [spec.dir, path.dirname(spec.dir)].find((d) => io.exists(d));
    if (seen && await fromHost(seen).catch(() => false)) return 'gone';
    const host = hostFiles ? await hostFiles.check(spec).catch(() => null) : null;
    return host === 'present' ? 'unmounted' : host === 'gone' ? 'gone' : 'unknown';
  }

  function unreachableReason(spec, state) {
    if (state === 'self') return `These are Captain's own compose files in ${spec.dir}, which aren't mounted in it: change its container settings on the Settings page.`;
    if (state === 'unmounted') return `Its compose files are on the host in ${spec.dir}, but that folder isn't mounted in Captain: mount it at the same path.`;
    if (state === 'gone') {
      return io.exists(spec.dir) ? `Its compose file is gone from ${spec.dir}: moved or deleted on the host.` : `${spec.dir} is gone: moved or deleted on the host.`;
    }
    if (readOnly()) return `Captain can't see ${spec.dir}, and in read-only mode it can't check whether the files are still on the host.`;
    return `Captain can't see ${spec.dir}: mount it at the same path, or adopt the project if its files are gone.`;
  }

  function describe({ project, spec, self = false, containers = [] }, state) {
    const running = containers.filter((c) => c.state === 'running').length;
    // Also restarting and paused ones: the containers Stop acts on.
    const active = containers.filter((c) => isActive(c.state)).length;
    const total = containers.length;
    const reachable = isReachable(spec);
    const reason = !spec
      ? "Its containers don't record their compose files."
      : !reachable ? unreachableReason(spec, state)
      : edits.blocked(spec);
    const last = edits.lastEdit(project);
    return {
      name: project,
      dir: spec?.dir || null,
      files: spec ? spec.files.map((f) => path.basename(f)) : [],
      env: Boolean(spec && io.exists(path.join(spec.dir, '.env'))),
      inRoot: inRoot(spec?.dir),
      self: Boolean(self),
      running,
      active,
      total,
      state: !total ? 'not started' : running === total ? 'running' : active ? 'partly running' : 'stopped',
      reachable,
      editable: reachable && !reason,
      reason: reason || null,
      git: reachable ? io.isGitRepo(spec.dir) : false,
      lastEdit: last ? { at: last.at, kind: last.kind, file: path.basename(last.file) } : null,
      canDeploy: reachable && !self && !readOnly(),
      canDelete: reachable && inRoot(spec?.dir) && !self,
      fileState: state,
      // Containers whose compose files are gone (or never recorded) can get a new compose file. Not
      // when the files are still on the host: mounting them is the fix.
      canAdopt: Boolean(inspectProject) && total > 0 && !self && ['gone', 'unknown', 'unrecorded'].includes(state),
    };
  }

  /** Every project, the stacks folder, and the latest edits across projects. */
  async function list() {
    const groups = await listGroups();
    const seen = new Set(groups.map((g) => g.project));
    const fromRoot = rootProjects().filter((p) => !seen.has(p.project));
    const projects = (await Promise.all([...groups, ...fromRoot].map(async (g) => describe(g, await fileState(g.spec, g.self)))))
      .sort((a, b) => a.name.localeCompare(b.name));
    return {
      ...rootInfo(),
      editing: enabled() && !readOnly(),
      readOnly: readOnly(),
      projects,
      recent: edits.recentEdits(15).map((e) => ({ ...e, file: path.basename(e.file) })),
    };
  }

  function assertCanCreate() {
    const info = rootInfo();
    if (!info.canCreate) throw httpError(info.root && !readOnly() && enabled() ? 409 : 403, info.reason);
    return info.root;
  }

  /**
   * Create <root>/<name>/compose.yaml (and .env) after `docker compose config` accepts it. The
   * files are written to a hidden staging folder first and moved into place only when valid, so
   * a rejected project leaves nothing behind. `dryRun` only checks.
   */
  async function create({ name, content, env = '', dryRun = false, deploy = false, adopt = false } = {}) {
    if (typeof name !== 'string' || !NAME_RE.test(name)) {
      throw httpError(400, 'Use a name of lowercase letters, digits, - and _ (starting with a letter or digit, up to 63 characters).');
    }
    if (typeof content !== 'string' || !content.trim()) throw httpError(400, 'The compose file is empty.');
    if (typeof env !== 'string') throw httpError(400, 'env must be text');
    for (const t of [content, env]) {
      if (t.includes('\0')) throw httpError(400, 'content has a NUL byte');
      if (Buffer.byteLength(t) > COMPOSE_MAX_BYTES) throw httpError(413, `files are limited to ${COMPOSE_MAX_BYTES / 1024} KB here`);
    }
    const dir = assertCanCreate();
    const target = path.join(dir, name);
    const taken = () => io.exists(target) || rootProjects().some((p) => p.project === name);
    if (taken()) throw httpError(409, `${target} already exists.`);
    // Adopting takes over the project's own containers, so its name is meant to be in use.
    if (!adopt && (await listGroups()).some((g) => g.project === name)) {
      throw httpError(409, `A compose project called ${name} is already running elsewhere; pick another name.`);
    }

    const release = locks.acquire([name], 'create project');
    const staging = path.join(dir, `${STAGING}${name}-${crypto.randomBytes(4).toString('hex')}`);
    let moved = false;
    try {
      if (taken()) throw httpError(409, `${target} already exists.`);
      io.mkdir(staging);
      const file = path.join(staging, 'compose.yaml');
      io.write(file, content);
      if (env.trim()) io.write(path.join(staging, '.env'), env);
      const check = await validate(name, { dir: staging, files: [file] }, file, content);
      if (!check.ok) {
        const error = String(check.error || 'docker compose config rejected the file').split(staging).join(target);
        throw httpError(422, error, { line: check.line ?? null });
      }
      if (dryRun) return { ok: true, valid: true, warnings: check.warnings || [] };
      io.rename(staging, target);
      moved = true;
    } finally {
      if (!moved) { try { io.remove(staging); } catch { /* never made */ } }
      release();
    }

    const file = path.join(target, 'compose.yaml');
    edits.recordCreate(name, file, content, adopt ? 'adopt' : 'create');
    actionLog.add({
      kind: adopt ? 'compose-adopt' : 'compose-create', target: name, project: name, status: 'done', endedAt: now(),
      detail: `${adopt ? 'adopted into' : 'created'} ${file}${env.trim() ? ' and .env' : ''}${deploy ? ', then deploy' : ''}`,
    });
    const result = { ok: true, project: name, dir: target, file };
    if (!deploy) return result;
    try {
      const job = await startRebuild(name);
      return { ...result, jobId: job.jobId };
    } catch (e) {
      return { ...result, deployError: e.message };
    }
  }

  // A project that can be deleted: in COMPOSE_ROOT, really there (no symlink out of it), not Captain.
  async function deletable(name) {
    if (typeof name !== 'string' || !NAME_RE.test(name)) throw httpError(400, 'bad project name');
    const group = (await listGroups()).find((g) => g.project === name) || null;
    const spec = group?.spec || rootSpec(name);
    const { root: dir } = rootInfo();
    if (!dir || !spec || !inRoot(spec.dir) || path.basename(spec.dir) !== name) {
      throw httpError(409, `Captain only deletes projects in its stacks folder (COMPOSE_ROOT${dir ? `, ${dir}` : ''}).`);
    }
    if (group?.self) throw httpError(409, "Captain can't delete its own project.");
    let real;
    try { real = io.realpath(spec.dir); } catch { throw httpError(404, `${spec.dir} is not there.`); }
    if (real !== path.join(io.realpath(dir), name)) {
      throw httpError(409, `${spec.dir} points somewhere else (a link); delete it on the host.`);
    }
    return { spec, group };
  }

  /** What deleting a project would remove: containers, volumes, and the folder. */
  async function deletePreview(name) {
    const { spec, group } = await deletable(name);
    let size = { files: 0, bytes: 0 };
    try { size = io.size(spec.dir); } catch { /* unreadable: shown as unknown */ }
    return {
      name,
      dir: spec.dir,
      containers: group?.containers || [],
      volumes: await listVolumes(name).catch(() => []),
      size,
      reason: assertCanDelete(),
    };
  }

  function assertCanDelete() {
    if (readOnly()) return 'Captain is in read-only mode.';
    if (!enabled()) return 'Editing is off. Set COMPOSE_EDIT=true to delete projects here.';
    const { root: dir } = rootInfo();
    if (!io.writable(dir)) return `${dir} is mounted read-only.`;
    return null;
  }

  /**
   * Delete a project: `docker compose down` (with `--volumes` only when asked), then remove its
   * folder. Needs the project's name typed back as `confirm`. If down fails, the folder is kept.
   */
  async function remove(name, { confirm, volumes = false } = {}) {
    const { spec, group } = await deletable(name);
    const reason = assertCanDelete();
    if (reason) throw httpError(403, reason);
    if (confirm !== name) throw httpError(400, `Type ${name} to confirm.`);
    const release = locks.acquire([name], 'delete project');
    let output = '';
    try {
      if (group?.containers?.length || volumes) {
        const r = await down(name, spec, { volumes: volumes === true });
        output = r.output || '';
        if (!r.ok) throw httpError(500, 'docker compose down failed, so the folder was kept. See the output.', { output });
      }
      io.remove(spec.dir);
    } finally {
      release();
    }
    edits.forget(name);
    actionLog.add({
      kind: 'compose-delete', target: name, project: name, status: 'done', endedAt: now(),
      detail: `deleted ${spec.dir}${group?.containers?.length ? ' and its containers' : ''}${volumes ? ' and volumes' : ''}`,
    });
    return { ok: true, output };
  }

  // A project that can be adopted: running containers of a compose project whose files are gone.
  async function adoptable(name) {
    if (typeof name !== 'string' || !NAME_RE.test(name)) throw httpError(400, 'bad project name');
    if (!inspectProject) throw httpError(501, 'Adopting isn’t available here.');
    const group = (await listGroups()).find((g) => g.project === name);
    if (!group?.containers?.length) throw httpError(404, 'project not found');
    if (group.self) throw httpError(409, "Captain can't adopt its own project.");
    const state = await fileState(group.spec, group.self);
    if (state === 'ok') throw httpError(409, 'Its compose files are there: open the project to edit them.');
    if (state === 'unmounted') {
      throw httpError(409, `Its compose files are still on the host in ${group.spec.dir}: mount that folder in Captain instead of adopting.`);
    }
    return group;
  }

  /**
   * What adopting would write: compose.yaml and .env for <root>/<name>, made from the project's
   * containers, with notes on what needs a look. Nothing is written.
   */
  async function adoptPreview(name) {
    const group = await adoptable(name);
    const made = adoptCompose({ project: name, ...(await inspectProject(name)) });
    const info = rootInfo();
    const dir = info.root ? path.join(info.root, name) : null;
    const taken = Boolean(dir && io.exists(dir));
    return {
      name,
      from: group.spec?.dir || null,
      dir,
      file: dir ? path.join(dir, 'compose.yaml') : null,
      containers: group.containers,
      ...made,
      canAdopt: info.canCreate && !taken,
      reason: !info.canCreate ? info.reason : taken ? `${dir} already exists: move it away first.` : null,
    };
  }

  /**
   * Adopt: write the reviewed compose.yaml and .env to <root>/<name> (checked by `docker compose
   * config` first, like a new project), then `docker compose up -d` when `deploy`: Compose takes over
   * the containers with the same project name, and recreates any whose settings differ. `dryRun`
   * only checks.
   */
  async function adopt(name, { content, env = '', deploy = true, dryRun = false } = {}) {
    await adoptable(name);
    return create({ name, content, env, deploy: deploy !== false, dryRun: dryRun === true, adopt: true });
  }

  return { list, create, deletePreview, remove, rootSpec, rootInfo, adoptPreview, adopt };
}

/** File access for the real backend: the editor's io plus folder operations. */
export function createFsProjectIo(fs) {
  return {
    ...createFsComposeIo(fs),
    listDirs: (dir) => fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name),
    mkdir: (dir) => fs.mkdirSync(dir, { mode: 0o755 }),
    rename: (from, to) => fs.renameSync(from, to),
    remove: (dir) => fs.rmSync(dir, { recursive: true }),
    realpath: (p) => fs.realpathSync(p),
    // Walks without following links, and stops counting at 50,000 entries.
    size: (dir) => {
      let files = 0;
      let bytes = 0;
      const stack = [dir];
      while (stack.length && files < 50_000) {
        const d = stack.pop();
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
          const p = path.join(d, e.name);
          if (e.isDirectory()) stack.push(p);
          else { files += 1; try { bytes += fs.lstatSync(p).size; } catch { /* gone */ } }
        }
      }
      return { files, bytes };
    },
  };
}
