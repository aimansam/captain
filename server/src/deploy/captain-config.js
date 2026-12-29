import crypto from 'node:crypto';
import { createStateDoc } from '../core/db.js';
import { backupPath } from '../core/self-update.js';
import {
  CONTEXTS_SCRIPT, DIRS_SCRIPT, INSTALL_MARKER, currentConfig, installedByScript, planConfig, validConfig, writeCommand, READ_ONLY_REASON,
} from '../core/captain-config.js';

// Changing Captain's own container settings from the Settings page (the pure parts are in
// core/captain-config.js). Captain writes its compose file and .env as install.sh would, keeping a
// copy of each, and starts the self-update helper in its settings mode: it recreates Captain from
// the same image, waits for it to be healthy and puts both copies back if it isn't. When the
// address changed, the new Captain waits CONFIRM_SEC for someone to confirm it can be reached at
// the new address, and goes back to the previous settings by itself if nobody does.

const STATE = 'captain-config';
export const CONFIRM_SEC = 180;
const CACHE_MS = 10_000;

const sha256 = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const dirOf = (f) => f.slice(0, f.lastIndexOf('/')) || '/';
const WORKING_DIR = 'com.docker.compose.project.working_dir';
const PROJECT = 'com.docker.compose.project';
const CONFIG_FILES = 'com.docker.compose.project.config_files';
const CONTEXTS_MS = 5 * 60_000;

const describe = (changes) => changes.map((c) => `${c.key} ${c.from || '(empty)'} → ${c.to || '(empty)'}`).join(', ');

export function createCaptainConfig({ docker, dataDir, kit, actionLog, httpError, env = process.env, now = Date.now }) {
  const doc = createStateDoc(dataDir, STATE, { migrate: false });
  let state = { pending: null, confirm: null, lastResult: null, ...(doc.read() || {}) };
  const save = (patch) => {
    state = { ...state, ...patch };
    doc.write(state);
  };

  // Captain's install as it is: its container, files and settings. Throws 409 when Captain can't
  // change them itself.
  async function load() {
    const me = await kit.self();
    if (!me) throw httpError(409, 'Captain isn’t running in a Docker container it can find, so these settings are changed by hand.');
    if (!me.compose) throw httpError(409, 'Captain wasn’t started by Docker Compose, so these settings are changed by hand.');
    if (!me.socket) throw httpError(409, 'Captain can’t find its Docker socket mount, so these settings are changed by hand.');
    const { dir, files } = me.compose;
    const envFile = `${dir}/.env`;
    const markerFile = `${dir}/${INSTALL_MARKER}`;
    const read = await kit.readFiles(me, [...new Set([...files, envFile, markerFile])]);
    const composeFile = files[0];
    const composeText = read.get(composeFile) ?? null;
    const envText = read.get(envFile) ?? null;
    const ok = installedByScript({ composeFiles: files, composeText, marker: read.get(markerFile) ?? null, envText });
    return { me, ok, composeFile, composeText, envFile, envText };
  }

  // The folders of this host's compose projects, as install.sh finds them: every container's, and
  // the folders they build from (a build context can be outside the project, like `context: ..`).
  async function detected(me) {
    const list = await docker.listContainers({ all: true, filters: { label: [WORKING_DIR] } });
    const dirs = list.map((c) => c.Labels?.[WORKING_DIR]).filter(Boolean);
    const projects = new Map();
    for (const c of list) {
      const l = c.Labels || {};
      if (l[PROJECT] && l[WORKING_DIR] && l[CONFIG_FILES] && l[WORKING_DIR] !== me.compose.dir) {
        projects.set(`${l[PROJECT]}\0${l[WORKING_DIR]}\0${l[CONFIG_FILES]}`, [l[PROJECT], l[WORKING_DIR], l[CONFIG_FILES]]);
      }
    }
    const found = await contexts(me, [...projects.keys()].sort().map((k) => projects.get(k)));
    return [...new Set([...dirs, ...found])].filter((d) => d !== me.compose.dir).sort();
  }

  // Their build contexts, from `docker compose config` in a helper that sees the host read-only.
  // Kept for a while: the Settings page asks often, and a project's build rarely moves.
  let known = null;
  async function contexts(me, projects) {
    if (!projects.length) return [];
    const key = JSON.stringify(projects);
    if (known?.key === key && now() - known.at < CONTEXTS_MS) return known.list;
    let list = [];
    try {
      const r = await kit.runOnce(me, ['sh', '-c', CONTEXTS_SCRIPT, 'captain-contexts', '/host', ...projects.flat()], { binds: ['/:/host:ro'], kind: 'read' });
      if (r.code === 0) list = [...new Set(r.out.split('\n').filter((d) => d.startsWith('/')))];
    } catch { /* the folders found without them */ }
    known = { key, at: now(), list };
    return list;
  }

  // Which of these folders exist on the host. A helper sees the host's files read-only for this.
  async function existing(me, dirs) {
    if (!dirs.length) return new Set();
    const r = await kit.runOnce(me, ['sh', '-c', DIRS_SCRIPT, 'captain-dirs', ...dirs], { binds: ['/:/host:ro'], kind: 'read' });
    if (r.code !== 0) throw httpError(500, `Checking the folders failed: ${r.err.trim() || `exit ${r.code}`}`);
    return new Set(r.out.split('\n').filter(Boolean));
  }

  const view = () => ({
    confirm: state.confirm ? { ...state.confirm, secondsLeft: Math.max(0, Math.round((state.confirm.deadline - now()) / 1000)) } : null,
    lastResult: state.lastResult,
    applying: Boolean(state.pending),
  });

  let cache = null;
  async function info() {
    if (cache && now() - cache.at < CACHE_MS) return { ...cache.value, ...view() };
    // Reading Captain's files on the host takes a helper container.
    if (env.READ_ONLY === 'true') {
      return { available: false, reason: READ_ONLY_REASON, readOnly: true, ...view() };
    }
    let value;
    try {
      const { me, ok, composeFile, envFile, envText } = await load();
      if (!ok.ok) value = { available: false, reason: ok.reason };
      else {
        const config = currentConfig(envText);
        const mounted = (me.binds || [])
          .filter((b) => b.source !== me.socket && b.target !== '/data')
          .map((b) => ({ path: b.source, rw: b.rw }));
        value = {
          available: true, config, detected: await detected(me), mounted, composeFile, envFile,
          readOnly: env.READ_ONLY === 'true',
        };
      }
    } catch (e) {
      if (e.status !== 409) throw e;
      value = { available: false, reason: e.message };
    }
    cache = { at: now(), value };
    return { ...value, ...view() };
  }

  // The reviewed change: what .env and the compose file become for the wanted settings.
  async function plan(body = {}) {
    const loaded = await load();
    if (!loaded.ok.ok) throw httpError(409, loaded.ok.reason);
    const current = currentConfig(loaded.envText);
    const v = validConfig(body, current);
    if (v.error) throw httpError(400, v.error);
    const found = await detected(loaded.me);
    const wanted = v.config;
    const candidates = [...(wanted.stacks === 'auto' ? found : Array.isArray(wanted.stacks) ? wanted.stacks : [])];
    const there = await existing(loaded.me, candidates);
    const p = planConfig({
      envText: loaded.envText,
      wanted,
      detected: found,
      selfDir: loaded.me.compose.dir,
      // Docker creates the stacks folder when it's missing, as install.sh does.
      exists: (d) => d === wanted.composeRoot || there.has(d),
      browserHost: typeof body.browserHost === 'string' ? body.browserHost : '',
    });
    const missing = Array.isArray(wanted.stacks) ? wanted.stacks.filter((d) => !there.has(d)) : [];
    return { loaded, current, wanted, p, missing };
  }

  async function preview(body = {}) {
    const { loaded, current, wanted, p, missing } = await plan(body);
    return {
      composeFile: loaded.composeFile,
      envFile: loaded.envFile,
      before: loaded.composeText,
      after: p.composeText,
      // Only Captain's own keys: the rest of .env holds the password.
      changes: p.changes,
      mounts: p.mounts,
      missing,
      addressChanged: p.addressChanged,
      from: { port: current.port, bind: current.bind, https: current.https },
      to: { port: wanted.port, bind: wanted.bind, https: wanted.https },
      hash: { compose: sha256(loaded.composeText), env: sha256(loaded.envText) },
      nothing: !p.changes.length && p.composeText === loaded.composeText,
    };
  }

  // Writes both files (if they still match what was reviewed) and starts the helper.
  async function write({ me, items, detail, record }) {
    const dir = dirOf(items[0].file);
    const w = await kit.runOnce(me, writeCommand(items), { binds: [...new Set(items.map((i) => dirOf(i.file)))].map((d) => `${d}:${d}`), kind: 'edit' });
    if (w.code === 3) throw httpError(409, 'Captain’s compose file or .env changed since you reviewed them. Review the change again.');
    if (w.code !== 0) throw httpError(500, `Writing Captain’s settings in ${dir} failed: ${w.err.trim() || `exit ${w.code}`}`);
    cache = null;
    const started = await kit.launch({ me, plan: {}, to: null, restore: items.map((i) => ({ file: i.file, from: i.backup })), settings: { detail } });
    save({ pending: { ...record, actionId: started.actionId, at: now() } });
    return started;
  }

  async function apply(body = {}) {
    kit.assertWritable();
    if (state.pending) throw httpError(409, 'Captain is already being recreated with new settings.');
    if (state.confirm) throw httpError(409, 'Confirm or undo the last change first.');
    const { hash } = body;
    if (!hash || typeof hash.compose !== 'string' || typeof hash.env !== 'string') throw httpError(400, 'Review the change first (hash is missing).');
    const { loaded, current, wanted, p } = await plan(body);
    if (sha256(loaded.composeText) !== hash.compose || sha256(loaded.envText) !== hash.env) {
      throw httpError(409, 'Captain’s compose file or .env changed since you reviewed them. Review the change again.');
    }
    if (!p.changes.length && p.composeText === loaded.composeText) throw httpError(409, 'Nothing would change.');
    const t = now();
    const items = [
      { file: loaded.composeFile, sha256: hash.compose, content: p.composeText, backup: backupPath(loaded.composeFile, t) },
      { file: loaded.envFile, sha256: hash.env, content: p.envText, backup: backupPath(loaded.envFile, t) },
    ];
    const detail = `New container settings: ${describe(p.changes) || 'the compose file is rewritten'} (previous copies ${items[0].backup}, ${items[1].backup})`;
    const started = await write({
      me: loaded.me, items, detail,
      record: {
        changes: p.changes, addressChanged: p.addressChanged, undo: false,
        from: { port: current.port, bind: current.bind, https: current.https }, to: { port: wanted.port, bind: wanted.bind, https: wanted.https },
        files: { compose: loaded.composeFile, env: loaded.envFile },
        backups: { compose: items[0].backup, env: items[1].backup },
      },
    });
    return { ...started, addressChanged: p.addressChanged, to: { port: wanted.port, bind: wanted.bind, https: wanted.https }, confirmSec: CONFIRM_SEC };
  }

  // Puts back the copies kept before the last change, and recreates Captain with them.
  let undoing = false;
  async function undo({ auto = false } = {}) {
    kit.assertWritable();
    const c = state.confirm;
    if (!c) throw httpError(409, 'There is no change waiting to be confirmed.');
    if (undoing || state.pending) throw httpError(409, 'Captain is already going back to the previous settings.');
    undoing = true;
    try {
      const me = await kit.self();
      if (!me?.compose) throw httpError(409, 'Captain can’t find its compose setup.');
      const read = await kit.readFiles(me, [c.files.compose, c.files.env, c.backups.compose, c.backups.env]);
      const now1 = now();
      const items = [];
      for (const k of ['compose', 'env']) {
        const text = read.get(c.files[k]);
        const copy = read.get(c.backups[k]);
        if (text == null || copy == null) throw httpError(409, `The copy of ${c.files[k]} is missing; change it back by hand.`);
        items.push({ file: c.files[k], sha256: sha256(text), content: copy, backup: backupPath(c.files[k], now1) });
      }
      const detail = `${auto ? 'Nobody confirmed the new address in time: going' : 'Going'} back to the previous container settings (port ${c.from.port}${c.from.bind ? `, address ${c.from.bind}` : ''})`;
      save({ confirm: null });
      try {
        return await write({
          me, items, detail,
          record: {
            changes: (c.changes || []).map((x) => ({ key: x.key, from: x.to, to: x.from })), addressChanged: true, undo: true, auto,
            from: c.to, to: c.from, files: c.files, backups: { compose: items[0].backup, env: items[1].backup },
          },
        });
      } catch (e) {
        save({ confirm: c });
        throw e;
      }
    } finally {
      undoing = false;
    }
  }

  function confirm() {
    kit.assertWritable();
    const c = state.confirm;
    if (!c) throw httpError(409, 'There is no change waiting to be confirmed.');
    save({ confirm: null, lastResult: { ...state.lastResult, confirmed: true } });
    actionLog.add({
      kind: 'captain-settings', target: 'captain', status: 'done', endedAt: now(),
      detail: `Confirmed the new address (port ${c.to.port}${c.to.bind ? `, address ${c.to.bind}` : ''})`,
    });
    return view();
  }

  // The helper's outcome, read by whichever Captain runs afterwards.
  kit.onSettingsResult((r, actionId) => {
    const p = state.pending;
    if (!p || (actionId && p.actionId !== actionId)) return;
    const ok = r.status === 'applied';
    cache = null;
    save({
      pending: null,
      confirm: ok && p.addressChanged && !p.undo ? { ...p, deadline: now() + CONFIRM_SEC * 1000 } : null,
      lastResult: {
        status: r.status, detail: r.detail, log: r.log, at: now(), undo: Boolean(p.undo), auto: Boolean(p.auto),
        changes: p.changes, from: p.from, to: p.to,
      },
    });
  });

  // Goes back by itself when the new address wasn't confirmed in time.
  async function tick() {
    // A helper that went away without a result (removed by hand, Docker restarted).
    if (state.pending && now() - state.pending.at > 10 * 60_000) {
      const busy = (await kit.helpers('update').catch(() => [{ State: 'running' }])).some((h) => h.State === 'running');
      if (!busy) {
        save({ pending: null, lastResult: { status: 'failed', detail: 'the helper went away without saying how it went; check Captain’s compose file and .env', at: now() } });
      }
    }
    if (state.confirm && now() > state.confirm.deadline && !undoing && env.READ_ONLY !== 'true') {
      await undo({ auto: true }).catch((e) => console.error(`[captain-settings] going back didn't start: ${e.message}`));
    }
  }

  function startTimers() {
    const t = setInterval(() => tick().catch(() => {}), 5_000);
    t.unref?.();
    return () => clearInterval(t);
  }

  return { info, preview, apply, confirm, undo: () => undo(), pending: view, tick, startTimers };
}
