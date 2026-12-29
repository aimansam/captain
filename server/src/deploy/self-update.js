import crypto from 'node:crypto';
import { createStateDoc } from '../core/db.js';
import { splitLines } from './compose-text.js';
import {
  HELPER_LABEL, HELPER_NAME, READ_SCRIPT, RELEASES_API, RELEASES_URL, autoDue, backupPath, composeOf, dayOf,
  editCommand, helperCommand, helperMounts, helperResult, notesBetween, parseRead, planUpdate, proposeImageEdit,
  readReleases, refKind, validSettings, withNotes,
} from '../core/self-update.js';

// Updating Captain itself (the pure parts are in core/self-update.js). Captain asks GitHub for the
// newest release about twice a day (UPDATE_CHECK=false turns that off) and the registry whether
// its tag has a newer build. An update starts a helper container from Captain's current image,
// which pulls the new image, recreates Captain through compose, waits for it to be healthy and
// puts the previous image back if it isn't. Whichever Captain runs afterwards reads the helper's
// result, records it in Activity and removes the helper.

const STATE = 'self-update';
const CHECK_EVERY_MS = 12 * 3_600_000;
// "Check now" still waits this long between questions to GitHub (60 an hour without a token).
const FORCE_MIN_MS = 60_000;
// How long an update or settings change may be recorded as running with no helper container
// before it counts as lost. The helper exists from before the record is made, so this only has to
// cover a slow Docker.
const GONE_MS = 60_000;
const GONE = 'the update helper went away without saying how it went (removed outside Captain, or Docker restarted)';
const ACTION = `${HELPER_LABEL}.action`;
// 'settings' on a helper that recreates Captain with new container settings.
const MODE = `${HELPER_LABEL}.mode`;

const sha256 = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const dirOf = (f) => f.slice(0, f.lastIndexOf('/')) || '/';

/** A non-TTY container's log stream -> { out, err }. */
export function demux(buf) {
  const out = [];
  const err = [];
  let i = 0;
  while (buf && i + 8 <= buf.length) {
    const size = buf.readUInt32BE(i + 4);
    (buf[i] === 2 ? err : out).push(buf.subarray(i + 8, i + 8 + size).toString('utf8'));
    i += 8 + size;
  }
  return { out: out.join(''), err: err.join('') };
}

const withTimeout = (promise, ms, message) => {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); }),
  ]).finally(() => clearTimeout(timer));
};

export function createSelfUpdate({
  docker, dataDir, selfId, actionLog, notify = () => {}, httpError, env = process.env, fetchImpl = fetch, now = Date.now,
}) {
  const readOnly = env.READ_ONLY === 'true';
  const doc = createStateDoc(dataDir, STATE, { migrate: false });
  let state = {
    auto: false, hour: 4, lastAutoDay: null, notifiedVersion: null, latest: null, releaseUrl: null, lastCheckAt: 0,
    checkError: null, newerBuild: false, newerBuildFor: null, running: null, lastResult: null,
    // What the newest releases say; null until a version that keeps them has asked GitHub.
    releases: null,
    // The version that ran last, to notice an update made outside Captain.
    seen: null,
    // Ask GitHub at the next tick: the version that runs isn't among the releases kept.
    recheck: false,
    ...(doc.read() || {}),
  };
  const save = (patch) => {
    state = { ...state, ...patch };
    doc.write(state);
  };
  const current = () => env.CAPTAIN_VERSION || '';
  const checkEnabled = () => env.UPDATE_CHECK !== 'false';
  const assertWritable = () => {
    if (readOnly) throw httpError(403, 'read-only mode');
  };

  /** Captain's own container: its image reference and ID, compose labels and Docker socket. */
  async function self() {
    if (!selfId) return null;
    const c = await docker.getContainer(selfId).inspect().catch(() => null);
    if (!c) return null;
    const socketIn = env.DOCKER_SOCKET || '/var/run/docker.sock';
    const socket = (c.Mounts || []).find((m) => m.Type === 'bind' && m.Destination === socketIn)?.Source || null;
    const labels = c.Config?.Labels || {};
    const binds = (c.Mounts || []).filter((m) => m.Type === 'bind').map((m) => ({ source: m.Source, target: m.Destination, rw: m.RW !== false }));
    return {
      id: c.Id, name: String(c.Name || '').replace(/^\//, ''), ref: c.Config?.Image || '', imageId: c.Image, socket,
      compose: composeOf(labels), binds, createdAt: Date.parse(c.Created) || null,
    };
  }

  const planFor = (me) => planUpdate({
    current: current(),
    latest: state.latest,
    // A newer build found for the image Captain ran then, not the one it runs now.
    newerBuild: Boolean(me && state.newerBuild && state.newerBuildFor === me.imageId),
    ref: me?.ref,
    compose: me?.compose,
    socket: me?.socket,
  });

  async function fetchLatest() {
    const res = await fetchImpl(RELEASES_API, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'captain-update-check' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    const releases = readReleases(await res.json());
    if (!releases.length) throw new Error('GitHub lists no release with a version tag');
    return { latest: releases[0].version, releaseUrl: releases[0].url, releases };
  }

  // Whether the registry's image for Captain's tag differs from the one Captain runs. Asks the
  // registry through Docker for the tag's digest; nothing is pulled.
  async function newerBuildOf(me) {
    if (!me?.ref || refKind(me.ref).kind === 'digest') return false;
    const img = await docker.getImage(me.imageId).inspect();
    const digests = img.RepoDigests || [];
    // A locally built image has no registry digest to compare with.
    if (!digests.length) return false;
    const remote = (await docker.getImage(me.ref).distribution())?.Descriptor?.digest;
    return Boolean(remote) && !digests.some((d) => d.endsWith(`@${remote}`));
  }

  let checking = null;
  async function check({ force = false } = {}) {
    if (!force && !checkEnabled()) return;
    if (checking) return checking;
    // Right after updating from a version that didn't keep the release notes, ask once without waiting.
    const every = force || !state.releases || state.recheck ? FORCE_MIN_MS : CHECK_EVERY_MS;
    if (now() - (state.lastCheckAt || 0) < every) return;
    checking = (async () => {
      const patch = { lastCheckAt: now(), checkError: null, recheck: false, releases: state.releases || [] };
      try { Object.assign(patch, await fetchLatest()); } catch (e) { patch.checkError = e.message; }
      const me = await self();
      try {
        patch.newerBuild = await newerBuildOf(me);
        patch.newerBuildFor = me?.imageId || null;
      } catch { /* registry unreachable: keep the last answer */ }
      save(patch);
      const plan = planFor(me);
      if (plan.newVersion && state.notifiedVersion !== plan.newVersion) {
        save({ notifiedVersion: plan.newVersion });
        notify({ type: 'captain_update', current: current() || null, latest: plan.newVersion, mode: plan.mode, url: state.releaseUrl || RELEASES_URL });
      }
    })().finally(() => { checking = null; });
    return checking;
  }

  const helpers = (kind) =>
    docker.listContainers({ all: true, filters: { label: [kind ? `${HELPER_LABEL}=${kind}` : HELPER_LABEL] } });

  // A short helper run (reading or writing Captain's compose files, which aren't mounted into
  // Captain): no network, removed afterwards.
  async function runOnce(me, cmd, { binds, kind, envList = [] }) {
    assertWritable();
    const c = await docker.createContainer({
      Image: me.imageId,
      Entrypoint: [cmd[0]],
      Cmd: cmd.slice(1),
      Env: envList,
      Labels: { [HELPER_LABEL]: kind },
      HostConfig: { Binds: binds, NetworkMode: 'none' },
    });
    try {
      await c.start();
      const { StatusCode } = await withTimeout(c.wait(), 30_000, 'the helper took too long');
      const logs = demux(await c.logs({ stdout: true, stderr: true }));
      return { code: StatusCode, ...logs };
    } finally {
      await c.remove({ force: true }).catch(() => {});
    }
  }

  async function readFiles(me, paths) {
    const binds = [...new Set(paths.map(dirOf))].map((d) => `${d}:${d}:ro`);
    const r = await runOnce(me, ['sh', '-c', READ_SCRIPT, 'captain-read', ...paths], { binds, kind: 'read' });
    if (r.code !== 0) throw httpError(500, `Reading Captain’s compose files failed: ${r.err.trim() || `exit ${r.code}`}`);
    return parseRead(r.out);
  }

  // The reviewed change for a pinned version. Only the changed line is returned: the file may be
  // a .env with passwords in it.
  async function proposal() {
    const me = await self();
    const plan = planFor(me);
    if (plan.mode !== 'edit') throw httpError(409, plan.available ? 'This update needs no change to Captain’s compose setup.' : 'There is no update to install.');
    const envPath = `${me.compose.dir}/.env`;
    const files = await readFiles(me, [...new Set([...me.compose.files, envPath])]);
    const list = me.compose.files.filter((p) => files.get(p) != null).map((p) => ({ path: p, text: files.get(p) }));
    const envText = files.get(envPath);
    const r = proposeImageEdit(list, envText == null ? null : { path: envPath, text: envText }, plan.edit);
    if (!r.ok) throw httpError(409, `Captain can’t make this change itself: ${r.error}. Change it by hand, then press Update.`);
    const before = splitLines(r.before).lines;
    const after = splitLines(r.after).lines;
    return {
      me, plan, r,
      view: {
        file: r.file,
        line: r.line,
        before: before.length === after.length ? before[r.line - 1] : null,
        after: after[r.line - 1],
        summary: r.summary,
        hash: sha256(r.before),
        from: plan.edit.from,
        to: plan.edit.to,
        newVersion: plan.newVersion,
      },
    };
  }

  async function previewEdit() {
    return (await proposal()).view;
  }

  async function applyEdit({ file, hash } = {}) {
    assertWritable();
    if (typeof file !== 'string' || typeof hash !== 'string') throw httpError(400, 'file and hash are required');
    const { me, plan, r, view } = await proposal();
    if (view.file !== file || view.hash !== hash) {
      throw httpError(409, 'Captain’s compose setup changed since you reviewed it. Review the change again.');
    }
    const backup = backupPath(file, now());
    const dir = dirOf(file);
    const w = await runOnce(me, editCommand(file, hash, r.after, backup), { binds: [`${dir}:${dir}`], kind: 'edit' });
    if (w.code === 3) throw httpError(409, 'Captain’s compose setup changed since you reviewed it. Review the change again.');
    if (w.code !== 0) throw httpError(500, `Writing ${file} failed: ${w.err.trim() || `exit ${w.code}`}`);
    actionLog.add({
      kind: 'self-update-edit', target: me.name, project: me.compose.project, status: 'done', endedAt: now(),
      detail: `${file}: ${view.summary} (previous copy ${backup})`,
    });
    return launch({ me, plan, to: plan.edit.to, restore: [{ file, from: backup }] });
  }

  let starting = false;
  async function start({ auto = false } = {}) {
    assertWritable();
    const me = await self();
    const plan = planFor(me);
    if (plan.mode !== 'pull') {
      throw httpError(409, plan.mode === 'edit'
        ? 'Captain runs a pinned version: review the change to its compose setup first.'
        : plan.reason || 'There is no update to install.');
    }
    return launch({ me, plan, to: plan.newVersion || 'the newest build', auto });
  }

  // Starts the helper that recreates Captain. `restore` is [{ file, from }]: files written before
  // this, put back from their copies if the new container doesn't come up. `settings` is set when
  // the helper applies new container settings instead of pulling: { detail }.
  async function launch({ me, plan, to, auto = false, restore = [], settings = null }) {
    if (starting) throw httpError(409, 'An update is already starting.');
    starting = true;
    try {
      const list = await helpers('update');
      if (list.some((h) => h.State === 'running')) throw httpError(409, 'Captain is already being recreated: an update or new settings are already running.');
      // A finished helper keeps its name until its result is read.
      await reconcile();
      const cmd = helperCommand(me.compose, me.imageId);
      const mounts = new Map(helperMounts(me.compose).map((d) => [d, 'ro']));
      for (const r of restore) mounts.set(dirOf(r.file), 'rw');
      const binds = [`${me.socket}:/var/run/docker.sock`, ...[...mounts].map(([d, mode]) => `${d}:${d}:${mode}`)];
      const from = current() || me.ref;
      const action = actionLog.add(settings
        ? { kind: 'captain-settings', target: me.name, project: me.compose.project, key: 'self-update', detail: settings.detail }
        : {
          kind: 'self-update', target: me.name, project: me.compose.project, key: 'self-update',
          detail: `${auto ? 'Automatic update' : 'Update'}: ${from} → ${to}${plan.newVersion ? '' : ` (${me.ref})`}`,
        });
      if (action.deduped) throw httpError(409, 'Captain is already being recreated: an update or new settings are already running.');
      const envList = restore.flatMap((r, i) => [`CAPTAIN_RESTORE_FILE${i ? i + 1 : ''}=${r.file}`, `CAPTAIN_RESTORE_FROM${i ? i + 1 : ''}=${r.from}`]);
      if (settings) envList.push('CAPTAIN_MODE=settings');
      try {
        const c = await docker.createContainer({
          name: HELPER_NAME,
          Image: me.imageId,
          Entrypoint: [cmd[0]],
          Cmd: cmd.slice(1),
          Env: envList,
          Labels: { [HELPER_LABEL]: 'update', [ACTION]: action.id, ...(settings ? { [MODE]: 'settings' } : {}) },
          // Docker does the pulling; the helper only talks to it over the socket.
          HostConfig: { Binds: binds, NetworkMode: 'none' },
        });
        await c.start();
      } catch (e) {
        actionLog.update(action.id, { status: 'failed', error: e.message, endedAt: now() });
        throw e;
      }
      if (!settings) save({ running: { at: now(), actionId: action.id, from, to, auto } });
      return { started: true, actionId: action.id, to };
    } finally {
      starting = false;
    }
  }

  // Told the outcome of a settings helper: (result, actionId) => detail to record, or nothing.
  let settingsListener = null;
  const onSettingsResult = (fn) => { settingsListener = fn; };

  // A version that no helper installed (compose or the install script on the host) becomes the last
  // update too: otherwise the page goes on showing an older one as the latest.
  async function noteVersion() {
    const v = current();
    if (!v || state.seen === v) return;
    const last = state.lastResult;
    const patch = { seen: v };
    if (last?.version !== v && (state.seen || last)) {
      const at = (await self())?.createdAt || now();
      patch.lastResult = { status: 'updated', outside: true, detail: '', log: '', at, from: state.seen, to: v, version: v, auto: false };
    }
    // Its release notes: ask at the next tick instead of up to 12 hours later.
    if (!(state.releases || []).some((r) => r.version === v)) patch.recheck = true;
    save(patch);
  }

  // Reads finished helpers: records the outcome, notifies and removes them. Runs on start (the new
  // Captain, or the previous one after a rollback) and every few seconds. One that can't be removed
  // (read-only mode) is remembered as read, so its result isn't recorded and sent again.
  let reconciling = null;
  function reconcile() {
    reconciling ||= (async () => {
      let list;
      try { list = await helpers(); } catch { return; }
      const read = new Set((state.read || []).filter((id) => list.some((h) => h.Id === id)));
      const drop = async (h, c) => {
        if (await c.remove({ force: true }).then(() => true, () => false)) read.delete(h.Id);
        else read.add(h.Id);
      };
      for (const h of list) {
        if (h.State === 'running') continue;
        const c = docker.getContainer(h.Id);
        if (read.has(h.Id)) { await drop(h, c); continue; }
        if (h.Labels?.[HELPER_LABEL] === 'update' && h.State !== 'created') {
          const info = await c.inspect().catch(() => null);
          const logs = demux(await c.logs({ stdout: true, stderr: true }).catch(() => null));
          if (h.Labels?.[MODE] === 'settings') {
            const r = helperResult(`${logs.out}\n${logs.err}`, info?.State?.ExitCode ?? null, 'settings');
            const actionId = h.Labels?.[ACTION];
            const ok = r.status === 'applied';
            if (actionId) actionLog.update(actionId, { status: ok ? 'done' : 'failed', endedAt: now(), error: ok ? null : r.detail });
            try { await settingsListener?.(r, actionId); } catch (e) { console.error(`[captain-settings] ${e.message}`); }
            await drop(h, c);
            continue;
          }
          const r = helperResult(`${logs.out}\n${logs.err}`, info?.State?.ExitCode ?? null);
          const ok = r.status === 'updated' || r.status === 'current';
          const detail = r.status === 'current' ? 'Captain already ran the newest image' : r.detail;
          const actionId = h.Labels?.[ACTION] || state.running?.actionId;
          if (actionId) actionLog.update(actionId, { status: ok ? 'done' : 'failed', endedAt: now(), error: ok ? null : detail });
          const run = state.running || {};
          save({
            running: null,
            lastResult: { status: r.status, detail, log: r.log, at: now(), from: run.from || null, to: run.to || null, version: current() || null, auto: Boolean(run.auto) },
          });
          notify({ type: ok ? 'captain_updated' : 'captain_update_failed', status: r.status, detail, from: run.from || null, to: run.to || null, version: current() || null });
        }
        await drop(h, c);
      }
      if ([...read].join() !== (state.read || []).join()) save({ read: [...read] });
      // A helper that went away without a result: nothing will ever report on it, and until it's
      // recorded every later update and settings change is refused as already running.
      const helping = list.some((h) => h.Labels?.[HELPER_LABEL] === 'update' && !read.has(h.Id));
      if (!starting && !helping) {
        const lost = (at) => now() - (at || 0) > GONE_MS;
        const run = state.running;
        if (run && lost(run.at)) {
          const detail = `${GONE}; Captain runs ${current() || 'the same image'}`;
          save({
            running: null,
            lastResult: { status: 'failed', detail, log: '', at: now(), from: run.from || null, to: run.to || null, version: current() || null, auto: Boolean(run.auto) },
          });
          notify({ type: 'captain_update_failed', status: 'failed', detail, from: run.from || null, to: run.to || null, version: current() || null });
        }
        for (const a of actionLog.list({ limit: 20 })) {
          if (a.key === 'self-update' && (a.status === 'running' || a.status === 'queued') && lost(a.at)) {
            actionLog.update(a.id, { status: 'failed', endedAt: now(), error: GONE });
          }
        }
        // Not while an update may still be rolled back, or before its own result is read.
        if (!state.running) await noteVersion();
      }
    })().finally(() => { reconciling = null; });
    return reconciling;
  }

  async function status() {
    const me = await self();
    const plan = planFor(me);
    let running = null;
    const h = (await helpers('update').catch(() => [])).find((x) => x.State === 'running');
    if (h) {
      const logs = demux(await docker.getContainer(h.Id).logs({ stdout: true, stderr: true, tail: 30 }).catch(() => null));
      running = {
        since: state.running?.at || h.Created * 1000,
        to: state.running?.to || null,
        settings: h.Labels?.[MODE] === 'settings',
        log: `${logs.out}${logs.err}`.split('\n').filter(Boolean).slice(-20).join('\n'),
      };
    }
    const d = new Date(now());
    return {
      current: current() || null,
      latest: state.latest,
      releaseUrl: state.releaseUrl || RELEASES_URL,
      checkedAt: state.lastCheckAt || null,
      checkError: state.checkError,
      checkEnabled: checkEnabled(),
      ...plan,
      notes: notesBetween(state.releases, current(), plan.newVersion),
      ref: me?.ref || null,
      imageId: me?.imageId || null,
      compose: me?.compose ? { project: me.compose.project, dir: me.compose.dir, service: me.compose.service } : null,
      running,
      lastResult: withNotes(state.lastResult, state.releases),
      settings: { auto: state.auto, hour: state.hour },
      serverTime: { hour: d.getHours(), minute: d.getMinutes(), zone: Intl.DateTimeFormat().resolvedOptions().timeZone || null },
      readOnly,
    };
  }

  async function forceCheck() {
    await check({ force: true });
    return status();
  }

  async function setSettings(body = {}) {
    assertWritable();
    const v = validSettings(body);
    if (v.error) throw httpError(400, v.error);
    const next = { auto: state.auto, hour: state.hour, ...v.settings };
    // Switching it on in its own hour waits for tomorrow rather than updating straight away.
    const patch = { ...next };
    if (next.auto && !state.auto && new Date(now()).getHours() === next.hour) patch.lastAutoDay = dayOf(now());
    save(patch);
    actionLog.add({
      kind: 'self-update-settings', target: 'captain', status: 'done', endedAt: now(),
      detail: next.auto ? `Automatic updates on, daily at ${String(next.hour).padStart(2, '0')}:00 server time` : 'Automatic updates off',
    });
    return status();
  }

  // The automatic update: once a day in its hour, only when it needs no file change.
  async function tick() {
    await reconcile();
    if (!readOnly && autoDue(state, now())) {
      save({ lastAutoDay: dayOf(now()) });
      await check({ force: true }).catch(() => {});
      const me = await self();
      const plan = planFor(me);
      if (plan.mode === 'pull') {
        await launch({ me, plan, to: plan.newVersion || 'the newest build', auto: true })
          .catch((e) => console.error(`[self-update] automatic update didn't start: ${e.message}`));
      }
      return;
    }
    await check().catch(() => {});
  }

  function startTimers() {
    const t1 = setTimeout(() => tick().catch(() => {}), 30_000);
    const t2 = setInterval(() => tick().catch(() => {}), 10 * 60_000);
    const t3 = setInterval(() => reconcile().catch(() => {}), 15_000);
    for (const t of [t1, t2, t3]) t.unref?.();
    reconcile().catch(() => {});
    return () => { clearTimeout(t1); clearInterval(t2); clearInterval(t3); };
  }

  // What changing Captain's container settings (deploy/captain-config.js) builds on.
  const kit = { self, runOnce, readFiles, launch, helpers, onSettingsResult, assertWritable };

  return { status, check: forceCheck, start, previewEdit, applyEdit, setSettings, reconcile, tick, startTimers, kit };
}
