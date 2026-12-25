import crypto from 'node:crypto';
import path from 'node:path';
import { createStateDoc } from '../core/db.js';
import { applyServiceChanges, replaceImage } from './compose-text.js';
import { CHECKS } from '../security/security.js';

// The compose editor: shows a project's compose files (the ones its containers were started
// from) and its `.env`, proposes edits for Show fix and new image tags, and saves reviewed changes.
//
// Saving is opt-in (COMPOSE_EDIT=true and a writable mount), refused in read-only mode, checked
// with `docker compose config` first, refused when the file changed on disk since it was opened,
// and every save keeps the previous text so it can be restored. Save and rebuild records the edit
// on the deploy, so a failed health gate or a manual rollback puts the previous file back too.
//
// Everything that touches the outside is injected, so the real backend, the demo backend and the
// tests share this logic:
//   io.read(file) -> text            io.write(file, text)       io.writable(file) -> bool
//   io.exists(file or dir) -> bool   io.isGitRepo(dir) -> bool    (io.writable also takes a dir)
//   validate(project, spec, file, text) -> { ok, error }
//   resolveProject(name) -> { spec: { dir, files }, self }   (throws 404 when unknown)
//   fixFor(containerId, check) -> configFix(...) result
//   startRebuild(project, { composeEdit }) -> { jobId }
//   locks: createProjectLocks()      actionLog: createActionLog()

export const COMPOSE_MAX_BYTES = 256 * 1024;
const HISTORY_KEEP = 20;
const REF_RE = /^[\w][\w.\-/:@]{0,254}$/;

const httpError = (status, message, extra = {}) => Object.assign(new Error(message), { status, ...extra });
export const hashOf = (text) => crypto.createHash('sha256').update(String(text)).digest('hex');

/** 1-based number of the first line that differs, for pointing the editor at a change. */
export function firstChangedLine(before, after) {
  const a = String(before).split(/\r?\n/);
  const b = String(after).split(/\r?\n/);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  return i + 1;
}

/** Lines added and removed between two texts (a multiset count, enough for a summary). */
export function lineChanges(before, after) {
  const count = (t) => {
    const m = new Map();
    for (const l of String(t).split(/\r?\n/)) m.set(l, (m.get(l) || 0) + 1);
    return m;
  };
  const a = count(before);
  const b = count(after);
  let added = 0;
  let removed = 0;
  for (const [l, n] of b) added += Math.max(0, n - (a.get(l) || 0));
  for (const [l, n] of a) removed += Math.max(0, n - (b.get(l) || 0));
  return { added, removed };
}

export function createComposeEdits({
  dataDir = null, io, validate, resolveProject, fixFor, startRebuild, locks, actionLog,
  enabled = () => process.env.COMPOSE_EDIT === 'true',
  readOnly = () => process.env.READ_ONLY === 'true',
  now = Date.now,
}) {
  const store = createStateDoc(dataDir, 'compose-edits.json', { fallback: {}, migrate: false });
  let history = store.read() || {};
  const persist = () => store.write(history);

  const entriesOf = (project) => history[project] || [];
  function record(project, entry) {
    const list = [{ id: crypto.randomUUID(), at: now(), ...entry }, ...entriesOf(project)].slice(0, HISTORY_KEEP);
    history = { ...history, [project]: list };
    persist();
    return list[0];
  }
  const publicEntry = ({ before: _before, ...e }) => e;

  /** Every project's recent edits, newest first (without the saved text). */
  function recentEdits(limit = 20) {
    return Object.entries(history)
      .flatMap(([project, list]) => list.map((e) => ({ project, ...publicEntry(e) })))
      .sort((a, b) => b.at - a.at)
      .slice(0, limit);
  }
  const lastEdit = (project) => (entriesOf(project)[0] ? publicEntry(entriesOf(project)[0]) : null);

  /** Record a project created here, so its history starts with it. */
  // `kind` is 'create', or 'adopt' for a compose file written from a project's containers.
  function recordCreate(project, file, content, kind = 'create') {
    return publicEntry(record(project, {
      kind, file, before: '', hashBefore: hashOf(''), hashAfter: hashOf(content), ...lineChanges('', content),
    }));
  }

  /** Drop a deleted project's history, so a new project with the same name starts clean. */
  function forget(project) {
    if (!history[project]) return;
    const { [project]: _gone, ...rest } = history;
    history = rest;
    persist();
  }

  // The project's .env sits next to its compose files; compose reads it for ${VARIABLES}.
  const envPath = (spec) => path.join(spec.dir, '.env');
  const editableFiles = (spec) => [...spec.files, envPath(spec)];
  const readText = (file) => (io.exists(file) ? io.read(file) : '');

  // Why the files can't be saved, or null when they can.
  function blocked(spec, file = null) {
    if (readOnly()) return 'Captain is in read-only mode.';
    if (!enabled()) return 'Editing is off. Set COMPOSE_EDIT=true and mount the project folder without :ro to edit here.';
    const files = file ? [file] : spec.files;
    const ro = files.find((f) => (io.exists(f) ? !io.writable(f) : !io.writable(path.dirname(f))));
    if (ro) return `${ro} is mounted read-only. Mount ${spec.dir} without :ro to edit here.`;
    return null;
  }

  function readOne(file, base) {
    let content;
    try { content = io.read(file); } catch (e) { return { ...base, error: `Couldn't read it: ${e.message}` }; }
    if (Buffer.byteLength(content) > COMPOSE_MAX_BYTES) {
      return { ...base, error: `Larger than ${COMPOSE_MAX_BYTES / 1024} KB; edit it on the host.` };
    }
    return { ...base, content, hash: hashOf(content), writable: io.writable(file) };
  }

  function readFiles(spec) {
    const files = spec.files.map((file) => {
      const base = { path: file, name: path.basename(file), kind: 'compose' };
      if (!io.exists(file)) return { ...base, error: `Not reachable from Captain: mount ${spec.dir} at the same path.` };
      return readOne(file, base);
    });
    // The .env: shown when it exists, offered as a new file when the folder can take one.
    const env = envPath(spec);
    const base = { path: env, name: '.env', kind: 'env' };
    if (io.exists(env)) files.push(readOne(env, base));
    else if (io.exists(spec.dir) && io.writable(spec.dir) && !blocked(spec)) files.push({ ...base, missing: true, content: '', hash: hashOf(''), writable: true });
    return files;
  }

  // A proposed edit: Show fix (or accepting its risk) for one container, or a new image tag.
  async function propose(project, files, { fix = null, image = null }) {
    const candidates = files.filter((f) => typeof f.content === 'string' && f.kind !== 'env');
    let attempt;
    let title;
    if (fix) {
      const f = await fixFor(fix.container, fix.check);
      if (!f.compose || f.compose.project !== project) throw httpError(400, 'that container is not part of this project');
      const changes = fix.accept ? [f.accept.change] : f.changes;
      const what = CHECKS[fix.check]?.title || fix.check;
      title = fix.accept
        ? `Accept the risk “${what}” for service ${f.compose.service}`
        : `Fix “${what}” on service ${f.compose.service}`;
      attempt = (text) => applyServiceChanges(text, f.compose.service, changes, { extra: fix.accept ? null : f.extra });
    } else {
      title = `Change the image from ${image.from} to ${image.to}`;
      attempt = (text) => replaceImage(text, image.from, image.to);
    }
    let firstFailure = null;
    for (const file of candidates) {
      const r = attempt(file.content);
      if (r.ok) {
        return {
          title, ok: true, file: file.path, content: r.content,
          line: firstChangedLine(file.content, r.content), changes: lineChanges(file.content, r.content),
        };
      }
      firstFailure ??= { title, ok: false, file: file.path, reason: r.reason, line: r.line ?? null };
    }
    return firstFailure || { title, ok: false, file: null, reason: 'no compose file to change', line: null };
  }

  /** The project's compose files, whether they can be edited, history, and an optional proposal. */
  async function composeFiles(project, { fix = null, image = null } = {}) {
    if (image && !(REF_RE.test(image.from || '') && REF_RE.test(image.to || ''))) throw httpError(400, 'bad image reference');
    if (fix && !(/^[\w.-]{1,128}$/.test(fix.container || '') && /^[a-z-]{1,40}$/.test(fix.check || ''))) {
      throw httpError(400, 'bad fix');
    }
    const { spec, self } = await resolveProject(project);
    const files = readFiles(spec);
    const reason = blocked(spec);
    const composeErr = files.find((f) => f.kind === 'compose' && f.error)?.error;
    return {
      project,
      dir: spec.dir,
      self: Boolean(self),
      files,
      editable: !reason && !composeErr,
      reason: reason || composeErr || null,
      canRebuild: !self,
      git: io.isGitRepo(spec.dir),
      history: entriesOf(project).map(publicEntry),
      proposal: fix || image ? await propose(project, files, { fix, image }) : null,
    };
  }

  /** One saved version's text (what the file held before that change), to review before restoring. */
  async function composeVersion(project, id) {
    const entry = entriesOf(project).find((e) => e.id === id);
    if (!entry) throw httpError(404, 'no such version');
    return { ...publicEntry(entry), content: entry.before };
  }

  // Lock the project briefly while a file is written, so a save can't land mid-rebuild.
  function writeLocked(project, kind, fn) {
    const release = locks.acquire([project], kind);
    try { return fn(); } finally { release(); }
  }

  function rebuildAfter(project, self, entry, rebuild) {
    if (!rebuild) return {};
    if (self) return { rebuildError: "Captain can't rebuild itself. Run `docker compose up -d` on the host." };
    return Promise.resolve(startRebuild(project, { composeEdit: { file: entry.file, entryId: entry.id } }))
      .then((job) => ({ jobId: job.jobId }))
      .catch((e) => ({ rebuildError: e.message }));
  }

  /** Check, then save, one compose file. `dryRun` only checks. */
  async function composeSave(project, { file, content, baseHash, dryRun = false, rebuild = false } = {}) {
    if (typeof file !== 'string' || typeof content !== 'string' || typeof baseHash !== 'string') {
      throw httpError(400, 'file, content and baseHash are required');
    }
    if (content.includes('\0')) throw httpError(400, 'content has a NUL byte');
    if (Buffer.byteLength(content) > COMPOSE_MAX_BYTES) throw httpError(413, `compose files are limited to ${COMPOSE_MAX_BYTES / 1024} KB here`);
    const { spec, self } = await resolveProject(project);
    if (!editableFiles(spec).includes(file)) throw httpError(400, 'that file is not one of this project\'s compose files');
    const reason = blocked(spec, file);
    if (reason) throw httpError(403, reason);
    const current = readText(file);
    if (hashOf(current) !== baseHash) {
      throw httpError(409, 'The file changed on disk since you opened it. Reload to see the new version, then make your change again.');
    }
    // Textareas give back \n; keep the file's own line endings.
    const next = /\r\n/.test(current) ? content.replace(/\r?\n/g, '\r\n') : content;
    if (next === current) throw httpError(400, 'nothing changed');
    const check = await validate(project, spec, file, next);
    if (!check.ok) throw httpError(422, check.error || 'docker compose config rejected the file', { line: check.line ?? null });
    const changes = lineChanges(current, next);
    if (dryRun) return { ok: true, valid: true, changes, warnings: check.warnings || [] };

    const entry = writeLocked(project, 'compose edit', () => {
      io.write(file, next);
      return record(project, {
        kind: 'save', file, before: current, hashBefore: hashOf(current), hashAfter: hashOf(next), ...changes,
      });
    });
    actionLog.add({
      kind: 'compose-edit', target: project, project, status: 'done', endedAt: now(),
      detail: `${path.basename(file)}: +${changes.added} −${changes.removed} lines${rebuild ? ', then rebuild' : ''}`,
    });
    return { ok: true, saved: publicEntry(entry), hash: entry.hashAfter, changes, ...(await rebuildAfter(project, self, entry, rebuild)) };
  }

  /** Put back the text a file had before a recorded change (itself recorded, so it can be undone). */
  async function composeRestore(project, { id, rebuild = false } = {}) {
    const { spec, self } = await resolveProject(project);
    const entry = entriesOf(project).find((e) => e.id === id);
    if (!entry) throw httpError(404, 'no such version');
    if (entry.kind === 'create' || entry.kind === 'adopt') throw httpError(409, 'that is when the project was created; there is no earlier version');
    if (!editableFiles(spec).includes(entry.file)) throw httpError(409, 'that file is no longer one of this project\'s compose files');
    const reason = blocked(spec, entry.file);
    if (reason) throw httpError(403, reason);
    const restored = writeLocked(project, 'compose restore', () => {
      const current = readText(entry.file);
      if (current === entry.before) throw httpError(409, 'the file already has that version');
      io.write(entry.file, entry.before);
      return record(project, {
        kind: 'restore', of: entry.id, file: entry.file, before: current,
        hashBefore: hashOf(current), hashAfter: hashOf(entry.before), ...lineChanges(current, entry.before),
      });
    });
    actionLog.add({
      kind: 'compose-restore', target: project, project, status: 'done', endedAt: now(),
      detail: `${path.basename(entry.file)}: restored the version from ${new Date(entry.at).toISOString()}${rebuild ? ', then rebuild' : ''}`,
    });
    return { ok: true, restored: publicEntry(restored), hash: restored.hashAfter, ...(await rebuildAfter(project, self, restored, rebuild)) };
  }

  /**
   * Called by a rollback (failed health gate, failed rolling update, manual Rollback) of a deploy
   * started by Save and rebuild: put the file back as it was, unless it was edited again since.
   */
  function restoreForRollback(project, composeEdit) {
    if (!composeEdit?.entryId) return false;
    const entry = entriesOf(project).find((e) => e.id === composeEdit.entryId);
    if (!entry) return false;
    try {
      const current = io.read(entry.file);
      if (hashOf(current) !== entry.hashAfter) return false;
      io.write(entry.file, entry.before);
      record(project, {
        kind: 'rollback', of: entry.id, file: entry.file, before: current,
        hashBefore: entry.hashAfter, hashAfter: hashOf(entry.before), ...lineChanges(current, entry.before),
      });
      return true;
    } catch (e) {
      console.error(`[compose] ${project}: couldn't restore ${entry.file} on rollback: ${e.message}`);
      return false;
    }
  }

  return {
    composeFiles, composeVersion, composeSave, composeRestore, restoreForRollback,
    recentEdits, lastEdit, recordCreate, forget, blocked,
  };
}

/** File access for the real backend. Writes in place, so owner, mode and single-file bind mounts survive. */
export function createFsComposeIo(fs) {
  return {
    exists: (file) => fs.existsSync(file),
    read: (file) => fs.readFileSync(file, 'utf8'),
    // A new .env can hold passwords: only its owner reads it. An existing file keeps its mode.
    write: (file, text) => fs.writeFileSync(file, text, path.basename(file) === '.env' ? { mode: 0o600 } : undefined),
    // W_OK fails with EROFS on a :ro mount even for root.
    writable: (file) => { try { fs.accessSync(file, fs.constants.W_OK); return true; } catch { return false; } },
    isGitRepo: (dir) => {
      for (let d = path.resolve(dir); ; d = path.dirname(d)) {
        if (fs.existsSync(path.join(d, '.git'))) return true;
        if (path.dirname(d) === d) return false;
      }
    },
  };
}
