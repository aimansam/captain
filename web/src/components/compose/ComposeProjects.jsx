import { useCallback, useEffect, useRef, useState } from 'react';
import { ago, api, fmtBytes, UnauthorizedError } from '../../api.js';
import { composeHref, go, href } from '../../router.js';
import { usePolling } from '../../hooks/usePolling.js';
import { useFocusTrap } from '../../hooks/useFocusTrap.js';
import RebuildModal from '../containers/RebuildModal.jsx';
import Drawer from '../layout/Drawer.jsx';
import RowMenu from '../layout/RowMenu.jsx';
import { Warn } from '../layout/Icons.jsx';
import { CodeArea, goToLine, KIND } from './ComposeEditor.jsx';

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const BLANK = `services:
  app:
    image: nginx:1.27-alpine
    restart: unless-stopped
    ports:
      - "127.0.0.1:8080:80"
`;

const STATE_BADGE = { running: 'running', stopped: 'exited', 'partly running': 'paused', 'not started': '' };

/** Every compose project on the host: state, whether it can be edited, and what to do with it. */
export default function ComposeProjects({ create, readOnly, onUnauthorized }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(null);
  const [job, setJob] = useState(null);
  const [rebuild, setRebuild] = useState(null);
  const [remove, setRemove] = useState(null);

  const fail = useCallback((e) => {
    if (e instanceof UnauthorizedError) onUnauthorized?.();
    else setError(e.message);
  }, [onUnauthorized]);

  const load = useCallback(async () => {
    try {
      setData(await api.composeProjects());
      setError('');
    } catch (e) { fail(e); }
  }, [fail]);
  usePolling(load, 10_000);

  const act = async (p, action) => {
    setBusy(p.name);
    setNotice('');
    try {
      if (action === 'deploy') {
        const r = await api.rebuild(p.name, false);
        setJob({ project: p.name, jobId: r.jobId, title: `Deploy “${p.name}”` });
      } else {
        const r = await api.projectAction(p.name, action);
        setNotice(`${action === 'up' ? 'Started' : 'Stopped'} ${r.changed} container${r.changed === 1 ? '' : 's'} of ${p.name}${r.failed ? ` (${r.failed} failed)` : ''}.`);
      }
      await load();
    } catch (e) { fail(e); } finally { setBusy(null); }
  };

  const created = (r, name) => {
    setNotice(`Created ${name} in ${r.dir}.${r.deployError ? ` It didn't start: ${r.deployError}` : r.jobId ? '' : ' Deploy it when you are ready.'}`);
    if (r.jobId) setJob({ project: name, jobId: r.jobId, title: `Deploy “${name}”` });
    go('compose');
    load();
  };

  if (!data) return error ? <p className="banner" role="alert">{error}</p> : <p className="muted">Loading projects…</p>;

  const notStarted = data.projects.filter((p) => p.state === 'not started').length;
  return (
    <div className="compose">
      <p className="muted small compose-where">
        Every compose project on this host{data.root ? <>. New projects go in <code>{data.root}</code></> : ''}.
      </p>
      {error && <p className="banner" role="alert">{error}</p>}
      {notice && <p className="banner ok-banner compose-msg" role="status">{notice}</p>}
      {data.reason && !readOnly && (
        <div className="compose-note">
          <b>Creating projects is off</b>
          <span>{data.reason}</span>
        </div>
      )}

      <section className="panel">
        <div className="panel-head compose-list-head">
          <h2>Projects</h2>
          <span className="muted small">{data.projects.length}{notStarted ? ` · ${notStarted} not started` : ''}</span>
          <span className="compose-head-actions">
            {data.canCreate
              ? <a className="btn-link small-btn" href={href('compose', 'new')}>New project</a>
              : <button className="small-btn" disabled title={data.reason || ''}>New project</button>}
          </span>
        </div>
        {data.projects.length === 0 ? (
          <p className="muted small">No compose projects yet{data.canCreate ? ': create one with New project.' : '.'}</p>
        ) : (
          <div className="ptable-c" role="table" aria-label="Compose projects">
            <div className="cprow cprow-head" role="row">
              <span role="columnheader">Name</span><span role="columnheader">Status</span><span role="columnheader">Files</span>
              <span role="columnheader">Last change</span><span role="columnheader" className="sr-only">Actions</span>
            </div>
            {data.projects.map((p) => (
              <ProjectRow key={p.name} p={p} readOnly={readOnly} editing={data.editing} busy={busy === p.name}
                onAction={act} onRebuild={() => setRebuild(p.name)} onDelete={() => setRemove(p.name)} />
            ))}
          </div>
        )}
      </section>

      <section className="panel">
        <div className="panel-head"><h2>Recent changes</h2><span className="muted small">made in Captain, across projects</span></div>
        {data.recent.length === 0 ? (
          <p className="muted small">No compose files changed through Captain yet.</p>
        ) : (
          <ul className="compose-history">
            {data.recent.map((e) => (
              <li key={e.id}>
                <span>
                  <a href={composeHref(e.project)}><b>{e.project}</b></a> {KIND[e.kind] || e.kind} <code>{e.file}</code>{' '}
                  <span className="muted small">+{e.added} −{e.removed} · {ago(e.at)}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {create && <NewProject data={data} onCreated={created} onUnauthorized={onUnauthorized} />}
      {rebuild && <RebuildModal project={rebuild} onClose={() => { setRebuild(null); load(); }} />}
      {job && <RebuildModal project={job.project} existingJob={job.jobId} title={job.title} onClose={() => { setJob(null); load(); }} />}
      {remove && (
        <DeleteDialog name={remove} onClose={() => setRemove(null)} onUnauthorized={onUnauthorized}
          onDeleted={(name) => { setRemove(null); setNotice(`Deleted ${name}.`); load(); }} />
      )}
    </div>
  );
}

function ProjectRow({ p, readOnly, editing, busy, onAction, onRebuild, onDelete }) {
  const menu = readOnly ? [] : [
    p.total > 0 && p.running < p.total && { label: 'Start', onSelect: () => onAction(p, 'up'), disabled: busy },
    p.running > 0 && !p.self && { label: 'Stop', onSelect: () => onAction(p, 'down'), disabled: busy },
    p.canDeploy && p.total > 0 && { label: 'Rebuild…', onSelect: onRebuild, disabled: busy },
    p.canDeploy && p.total === 0 && { label: 'Deploy', onSelect: () => onAction(p, 'deploy'), disabled: busy },
    p.canDelete && editing && { label: 'Delete…', onSelect: onDelete, danger: true, disabled: busy },
  ];
  return (
    <div className={`cprow ${busy ? 'busy' : ''}`} role="row">
      <span className="cp-name" role="cell">
        <a href={composeHref(p.name)}><b>{p.name}</b></a>
        {!p.reachable && (
          <span className="cp-warn" role="img" aria-label={`Not reachable: ${p.reason || ''}`} title={`Not reachable. ${p.reason || ''}`}><Warn /></span>
        )}
        {p.self && <span className="pill">Captain</span>}
      </span>
      <span role="cell">
        <span className={`badge ${STATE_BADGE[p.state] ?? ''}`}>{p.state}{p.total ? ` ${p.running}/${p.total}` : ''}</span>
      </span>
      <span className="cp-files muted small" role="cell" title={p.dir || ''}>
        {p.dir ? <code>{p.dir}</code> : 'folder unknown'}
        <span className="cp-file-list">{[...p.files, p.env && '.env', p.git && 'git'].filter(Boolean).join(' · ')}</span>
      </span>
      <span className="muted small" role="cell">
        {p.lastEdit ? `${(KIND[p.lastEdit.kind] || p.lastEdit.kind).toLowerCase()} ${ago(p.lastEdit.at)}` : '—'}
      </span>
      <span className="actions" role="cell">
        <a className="btn-link ghost small-btn" href={composeHref(p.name)} title={p.editable ? undefined : p.reason || 'View only'}>
          {p.editable ? 'Edit' : 'View'}
        </a>
        <RowMenu label={`More actions for ${p.name}`} items={menu} />
      </span>
    </div>
  );
}

/** A new project in the stacks folder: a name, a compose file (blank or a starter), an optional .env. */
function NewProject({ data, onCreated, onUnauthorized }) {
  const [templates, setTemplates] = useState([]);
  const [name, setName] = useState('');
  const [template, setTemplate] = useState('blank');
  const [content, setContent] = useState(BLANK);
  const [env, setEnv] = useState('');
  const [check, setCheck] = useState(null);
  const [busy, setBusy] = useState(false);
  const area = useRef(null);

  useEffect(() => { api.templates().then((r) => setTemplates(r.templates || []), () => {}); }, []);

  const dirty = content !== BLANK || env !== '' || name !== '';
  useEffect(() => {
    if (!dirty) return undefined;
    const warn = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const pick = (id) => {
    if (content !== BLANK && !templates.some((t) => t.compose === content)
      && !window.confirm('Replace the compose file you wrote with this template?')) return;
    setTemplate(id);
    setContent(id === 'blank' ? BLANK : templates.find((t) => t.id === id)?.compose || BLANK);
    setCheck(null);
  };

  const close = () => {
    if (dirty && !window.confirm('Discard this new project?')) return;
    go('compose');
  };
  const nameOk = NAME_RE.test(name);
  const submit = async ({ dryRun = false, deploy = false }) => {
    setBusy(true);
    setCheck(null);
    try {
      const r = await api.composeCreate({ name, content, env, dryRun, deploy });
      if (dryRun) setCheck({ ok: true, warnings: r.warnings || [] });
      else onCreated(r, name);
    } catch (e) {
      if (e instanceof UnauthorizedError) return onUnauthorized?.();
      setCheck({ ok: false, error: e.message, line: e.line, status: e.status });
      if (e.line) goToLine(area.current, e.line);
    } finally {
      setBusy(false);
    }
    return undefined;
  };

  if (!data.canCreate) {
    return (
      <Drawer title="New project" onClose={close}>
        <div className="compose-note"><b>Can’t create projects here</b><span>{data.reason}</span></div>
      </Drawer>
    );
  }

  const tpl = templates.find((t) => t.id === template);
  return (
    <Drawer title="New project" wide onClose={close}
      subtitle={<>a new folder in <code>{data.root}</code> with a <code>compose.yaml</code></>}>
      <div className="compose-new">
        <div className="compose-fields">
          <label>
            <span>Name</span>
            <input value={name} onChange={(e) => { setName(e.target.value.trim()); setCheck(null); }} placeholder="my-app"
              autoCapitalize="off" autoComplete="off" spellCheck={false} aria-invalid={Boolean(name) && !nameOk} />
            <span className={`small ${name && !nameOk ? 'bad-text' : 'muted'}`}>
              {name && !nameOk
                ? 'Lowercase letters, digits, - and _, starting with a letter or digit.'
                : <>Folder <code>{data.root}/{name || 'name'}</code> and compose project <code>{name || 'name'}</code>.</>}
            </span>
          </label>
          <label>
            <span>Start from</span>
            <select value={template} onChange={(e) => pick(e.target.value)}>
              <option value="blank">A small example (nginx)</option>
              {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
            <span className="small muted">{tpl ? tpl.description : 'Change the image, ports and volumes to what you need.'}</span>
          </label>
        </div>

        <h3 className="compose-sub">compose.yaml</h3>
        <CodeArea value={content} onChange={(t) => { setContent(t); setCheck(null); }} markLine={check?.line || null}
          areaRef={area} onSaveKey={() => nameOk && submit({ dryRun: true })} label="compose.yaml of the new project" />

        <h3 className="compose-sub">.env <span className="muted small">optional: values for <code>{'${VARIABLES}'}</code> in the compose file, such as passwords</span></h3>
        <CodeArea value={env} onChange={(t) => { setEnv(t); setCheck(null); }} label=".env of the new project" className="short" />

        {check && (check.ok ? (
          <p className="ok-text small compose-check" role="status">
            docker compose config accepts it.{check.warnings.length ? ` Warnings: ${check.warnings.join(' ')}` : ''}
          </p>
        ) : (
          <div className="banner compose-err" role="alert">
            <pre>{check.error}</pre>
            {check.line && <button className="ghost small-btn" onClick={() => goToLine(area.current, check.line)}>Go to line {check.line}</button>}
          </div>
        ))}

        <div className="confirm-actions compose-actions">
          <button className="ghost" onClick={close}>Cancel</button>
          <button className="ghost" disabled={!nameOk || busy} onClick={() => submit({ dryRun: true })} title="Run docker compose config on it (Ctrl+S)">
            {busy ? 'Checking…' : 'Check'}
          </button>
          <button className="ghost" disabled={!nameOk || busy} onClick={() => submit({})}>Create</button>
          <button disabled={!nameOk || busy} onClick={() => submit({ deploy: true })} title="Create it, then run docker compose up -d">
            Create and deploy
          </button>
        </div>
        <p className="muted small">
          Nothing is written until docker compose config accepts the file. Afterwards you can edit it, with history and undo, from the project list.
        </p>
      </div>
    </Drawer>
  );
}

/** Shows what goes (containers, volumes, the folder) and needs the name typed before deleting. */
function DeleteDialog({ name, onClose, onDeleted, onUnauthorized }) {
  const ref = useRef(null);
  useFocusTrap(ref);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState(null);
  const [typed, setTyped] = useState('');
  const [volumes, setVolumes] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.composeDeletePreview(name).then(setPreview, (e) => {
      if (e instanceof UnauthorizedError) onUnauthorized?.();
      else setError({ message: e.message });
    });
  }, [name, onUnauthorized]);
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && !busy && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, busy]);

  const doDelete = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.composeDelete(name, { confirm: typed, volumes });
      onDeleted(name);
    } catch (e) {
      if (e instanceof UnauthorizedError) return onUnauthorized?.();
      setError({ message: e.message, output: e.output });
    } finally {
      setBusy(false);
    }
    return undefined;
  };

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={`Delete project ${name}`} ref={ref}>
        <div className="modal-head">
          <h2>Delete {name}</h2>
          <button className="ghost" onClick={onClose} disabled={busy}>Close</button>
        </div>
        <div className="modal-body">
          {!preview && !error && <p className="muted">Checking what this removes…</p>}
          {preview && (
            <>
              {preview.containers.length > 0 ? (
                <p>
                  Stops and removes {preview.containers.length === 1 ? 'its container' : `its ${preview.containers.length} containers`}{' '}
                  (<code>docker compose down</code>): {preview.containers.map((c) => c.name).join(', ')}.
                </p>
              ) : <p>It has no containers.</p>}
              <p>
                Deletes the folder <code>{preview.dir}</code> ({preview.size.files} file{preview.size.files === 1 ? '' : 's'}, {fmtBytes(preview.size.bytes)}),
                including any data kept in it, such as bind mounts like <code>./data</code>.
              </p>
              {preview.volumes.length > 0 && (
                <label className="compose-check-row">
                  <input type="checkbox" checked={volumes} onChange={(e) => setVolumes(e.target.checked)} />
                  <span>
                    Also delete its volumes: {preview.volumes.join(', ')}. <b className="bad-text">Their data is gone for good.</b>
                    {!volumes && <span className="muted"> Left unticked, they stay and show up under unused volumes in Cleanup.</span>}
                  </span>
                </label>
              )}
              <p className="muted small">Captain’s change history for this project goes too. This can’t be undone.</p>
              {preview.reason ? (
                <p className="banner" role="alert">{preview.reason}</p>
              ) : (
                <label className="compose-confirm">
                  <span>Type <b>{name}</b> to confirm</span>
                  <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" autoCapitalize="off" spellCheck={false} />
                </label>
              )}
            </>
          )}
          {error && (
            <div className="banner compose-err" role="alert">
              {error.message}
              {error.output && <pre>{error.output}</pre>}
            </div>
          )}
        </div>
        <div className="modal-foot">
          <span />
          <div className="confirm-actions">
            <button className="ghost" onClick={onClose} disabled={busy}>Cancel</button>
            <button className="danger-btn" disabled={!preview || preview.reason || typed !== name || busy} onClick={doDelete}>
              {busy ? 'Deleting…' : volumes ? 'Delete project and volumes' : 'Delete project'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
