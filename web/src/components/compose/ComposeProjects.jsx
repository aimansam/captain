import { useCallback, useEffect, useRef, useState } from 'react';
import Dialog from '../layout/Dialog.jsx';
import { ago, api, fmtBytes, UnauthorizedError } from '../../api.js';
import { composeHref, go, href } from '../../router.js';
import { usePolling } from '../../hooks/usePolling.js';
import RebuildModal from '../containers/RebuildModal.jsx';
import Drawer from '../layout/Drawer.jsx';
import RowMenu from '../layout/RowMenu.jsx';
import Section from '../layout/Section.jsx';
import CopyButton from '../layout/CopyButton.jsx';
import { CodeArea, Counted, goToLine, KIND } from './ComposeEditor.jsx';
import StarterTemplates from './StarterTemplates.jsx';

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const BLANK = `services:
  app:
    image: nginx:1.27-alpine
    restart: unless-stopped
    ports:
      - "127.0.0.1:8080:80"
`;

const STATE_DOT = { running: 'running', 'partly running': 'paused' };

/** Every compose project on the host: state, whether it can be edited, and what to do with it. */
export default function ComposeProjects({ create, template, readOnly, onUnauthorized }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(null);
  const [job, setJob] = useState(null);
  const [rebuild, setRebuild] = useState(null);
  const [remove, setRemove] = useState(null);
  const [adopt, setAdopt] = useState(null);
  const [mount, setMount] = useState(null);
  // null until they're there: a link to one of them has to wait.
  const [templates, setTemplates] = useState(null);
  useEffect(() => { api.templates().then((r) => setTemplates(r.templates || []), () => setTemplates([])); }, []);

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

  const adopted = (r, name) => {
    setAdopt(null);
    setNotice(`Adopted ${name} into ${r.dir}.${r.deployError ? ` It didn't deploy: ${r.deployError}` : r.jobId ? '' : ' Deploy it when you are ready.'}`);
    if (r.jobId) setJob({ project: name, jobId: r.jobId, title: `Adopt “${name}”: docker compose up -d` });
    load();
  };

  if (!data) return error ? <p className="banner" role="alert">{error}</p> : <p className="muted">Loading projects…</p>;

  // What Captain can't read needs a decision, so it comes first and apart.
  const lost = data.projects.filter((p) => LOST.includes(p.fileState) && !p.reachable);
  const groups = [
    [lost, 'Files out of reach', 'Captain can’t edit or rebuild these until it can see their files.'],
    [data.projects.filter((p) => !lost.includes(p)), lost.length > 0 && 'Ready', 'Captain can read their files.'],
  ].filter(([list]) => list.length);
  return (
    <div className="compose">
      {error && <p className="banner" role="alert">{error}</p>}
      {notice && <p className="banner ok-banner compose-msg" role="status">{notice}</p>}
      {data.reason && !readOnly && (
        <div className="compose-note">
          <b>Creating projects is off</b>
          <span>{data.reason}</span>
        </div>
      )}

      <Section
        title="Projects" count={data.projects.length}
        hint={<>Every compose project on this host.{data.root && <> New ones go in <code>{data.root}</code>.</>}</>}
        actions={data.canCreate
          ? <a className="btn btn-main" href={href('compose', 'new')}>New project</a>
          : <button className="btn btn-main" disabled title={data.reason || ''}>New project</button>}
      >
        {data.projects.length === 0 ? (
          <p className="muted">No compose projects yet{data.canCreate ? ': create one with New project.' : '.'}</p>
        ) : (
          <div className="ptable-c" role="table" aria-label="Compose projects">
            <div className="cprow cprow-head" role="row">
              <span role="columnheader">Name</span><span role="columnheader">Status</span><span role="columnheader">Files</span>
              <span role="columnheader">Last change</span><span role="columnheader" className="sr-only">Actions</span>
            </div>
            {groups.map(([list, title, hint]) => (
              <div key={title || 'all'} role="rowgroup">
                {title && (
                  <div role="row"><div className="group-head" role="cell"><h3>{title} <span className="sec-count">{list.length}</span></h3><p>{hint}</p></div></div>
                )}
                {list.map((p) => (
                  <ProjectRow key={p.name} p={p} readOnly={readOnly} editing={data.editing} busy={busy === p.name}
                    onAction={act} onRebuild={() => setRebuild(p.name)} onDelete={() => setRemove(p.name)} onAdopt={() => setAdopt(p.name)} onMount={() => setMount(p)} />
                ))}
              </div>
            ))}
          </div>
        )}
      </Section>

      <div className="grid grid-cols-1 items-start gap-x-4 xl:grid-cols-2">
        <StarterTemplates templates={templates || []} canCreate={data.canCreate} />
        <Section title="Recent changes" hint="Compose files changed in Captain, across projects.">
          {data.recent.length === 0 ? (
            <p className="muted">No compose files changed through Captain yet.</p>
          ) : (
            <ul className="todo">
              {data.recent.map((e) => (
                <li key={e.id}>
                  <span className="todo-what">
                    <a href={composeHref(e.project)}>{e.project}</a>
                    <span>{KIND[e.kind] || e.kind}: {e.file} <Counted e={e} /></span>
                  </span>
                  <span className="when">{ago(e.at)}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>

      {create && templates && <NewProject key={template || 'blank'} data={data} templates={templates} from={template} onCreated={created} onUnauthorized={onUnauthorized} />}
      {mount && <MountHelp p={mount} onClose={() => setMount(null)} onAdopt={() => { setMount(null); setAdopt(mount.name); }} />}
      {adopt && <AdoptProject name={adopt} onClose={() => setAdopt(null)} onAdopted={adopted} onUnauthorized={onUnauthorized} />}
      {rebuild && <RebuildModal project={rebuild} onClose={() => { setRebuild(null); load(); }} />}
      {job && <RebuildModal project={job.project} existingJob={job.jobId} title={job.title} onClose={() => { setJob(null); load(); }} />}
      {remove && (
        <DeleteDialog name={remove} onClose={() => setRemove(null)} onUnauthorized={onUnauthorized}
          onDeleted={(name) => { setRemove(null); setNotice(`Deleted ${name}.`); load(); }} />
      )}
    </div>
  );
}

// The file states that are someone's to solve: mount the folder, or adopt the project.
const LOST = ['unmounted', 'gone', 'unknown', 'unrecorded'];

// Where a project's compose files are, when Captain can't read them.
const FILE_STATE = {
  unmounted: { text: 'On the host, not mounted in Captain', cls: 'warn-text' },
  gone: { text: 'Compose files gone: moved or deleted', cls: 'bad-text' },
  unknown: { text: 'Captain can’t see this folder', cls: 'warn-text' },
  unrecorded: { text: 'Compose files not recorded', cls: 'warn-text' },
  self: { text: 'Captain’s own: changed on the Settings page', cls: '' },
};

function ProjectRow({ p, readOnly, editing, busy, onAction, onRebuild, onDelete, onAdopt, onMount }) {
  const canMount = ['unmounted', 'unknown'].includes(p.fileState);
  const state = !p.reachable && FILE_STATE[p.fileState];
  const menu = readOnly ? [] : [
    p.canAdopt && { label: 'Adopt into Compose…', onSelect: onAdopt, disabled: busy },
    canMount && { label: 'How to mount…', onSelect: onMount },
    p.total > 0 && p.active < p.total && { label: 'Start', onSelect: () => onAction(p, 'up'), disabled: busy },
    p.active > 0 && !p.self && { label: 'Stop', onSelect: () => onAction(p, 'down'), disabled: busy },
    p.canDeploy && p.total > 0 && { label: 'Rebuild…', onSelect: onRebuild, disabled: busy },
    p.canDeploy && p.total === 0 && { label: 'Deploy', onSelect: () => onAction(p, 'deploy'), disabled: busy },
    p.canDelete && editing && { label: 'Delete…', onSelect: onDelete, danger: true, disabled: busy },
  ];
  return (
    <div className={`cprow ${busy ? 'busy' : ''}`} role="row">
      <span className="cp-name" role="cell">
        <a href={composeHref(p.name)}>{p.name}</a>
        {p.self && <span className="pill">Captain</span>}
        <span className="cp-dir" title={p.dir || ''}>{p.dir || 'folder unknown'}</span>
      </span>
      <span className="cp-state" role="cell">
        <span className={`dot ${STATE_DOT[p.state] || ''}`} aria-hidden="true" />
        <span>{p.state}</span>
        {p.total > 0 && <span className="muted">{p.running}/{p.total}</span>}
      </span>
      <span className="cp-files" role="cell">
        {state
          ? <span className={state.cls} title={p.reason || ''}>{state.text}</span>
          : <span className="muted">{[...p.files, p.env && '.env', p.git && 'git'].filter(Boolean).join(' · ')}</span>}
      </span>
      <span className="cp-last" role="cell">
        {p.lastEdit ? `${(KIND[p.lastEdit.kind] || p.lastEdit.kind).toLowerCase()} ${ago(p.lastEdit.at)}` : '—'}
      </span>
      <span className="actions" role="cell">
        {p.fileState === 'unmounted' ? (
          <button className="btn btn-sm" onClick={onMount} title={p.reason || ''}>How to mount</button>
        ) : p.canAdopt && !readOnly ? (
          <button className="btn btn-main btn-sm" onClick={onAdopt} disabled={busy} title={`${p.reason || ''} Write a compose file from its containers.`}>Adopt</button>
        ) : (
          <a className="btn btn-sm" href={composeHref(p.name)} title={p.editable ? undefined : p.reason || 'View only'}>
            {p.editable ? 'Edit' : 'View'}
          </a>
        )}
        <RowMenu label={`More actions for ${p.name}`} items={menu} />
      </span>
    </div>
  );
}

/** A new project in the stacks folder: a name, a compose file (blank or a starter), an optional .env. */
function NewProject({ data, templates, from, onCreated, onUnauthorized }) {
  const start = templates.find((t) => t.id === from);
  const [name, setName] = useState('');
  const [template, setTemplate] = useState(start?.id || 'blank');
  const [content, setContent] = useState(start?.compose || BLANK);
  const [env, setEnv] = useState('');
  const [check, setCheck] = useState(null);
  const [busy, setBusy] = useState(false);
  const area = useRef(null);

  const dirty = content !== (start?.compose || BLANK) || env !== '' || name !== '';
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
      subtitle={<>a new folder in <code>{data.root}</code> with a <code>compose.yaml</code></>} foot={<>
      <button className="btn" onClick={close}>Cancel</button>
      <button className="btn" disabled={!nameOk || busy} onClick={() => submit({ dryRun: true })} title="Run docker compose config on it (Ctrl+S)">
        {busy ? 'Checking…' : 'Check'}
      </button>
      <button className="btn" disabled={!nameOk || busy} onClick={() => submit({})}>Create</button>
      <button className="btn btn-main" disabled={!nameOk || busy} onClick={() => submit({ deploy: true })} title="Create it, then run docker compose up -d">
        Create and deploy
      </button>
    </>}>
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
            {check.line && <button className="btn btn-sm" onClick={() => goToLine(area.current, check.line)}>Go to line {check.line}</button>}
          </div>
        ))}

        <p className="muted small">
          Nothing is written until docker compose config accepts the file. Afterwards you can edit it, with history and undo, from the project list.
        </p>
      </div>
    </Drawer>
  );
}

/**
 * A project whose compose files Captain can't see, maybe because their folder isn't mounted in
 * Captain: how to mount it (install.sh installs find it by themselves).
 */
function MountHelp({ p, onClose, onAdopt }) {
  const line = `      - ${p.dir}:${p.dir}`;
  return (
    <Dialog label={`Mount the folder of ${p.name}`} title={`Mount ${p.name}’s folder`} onClose={onClose} foot={<>
      {p.canAdopt && <button className="btn" onClick={onAdopt}>Adopt instead…</button>}
      <CopyButton text={line.trim()} label="Copy the line" />
    </>}>
      {p.fileState === 'unmounted' ? (
        <p>Its compose files are still on the host in <code>{p.dir}</code>, but Captain only sees the folders mounted into it. Mount that folder at the same path and Captain can edit, rebuild and patch it.</p>
      ) : (
        <p>Captain can’t see <code>{p.dir}</code>, and Docker can’t say whether its files are still on the host. If they are, mount the folder at the same path. If they are gone, adopt the project instead.</p>
      )}
      <p><b>Installed with install.sh?</b> Run it again, or open <a href={href('settings', 'container')} onClick={onClose}>Settings → Container</a> with “every project found”: both find this project and mount its folder.</p>
      <p><b>Otherwise</b> add this line under <code>volumes:</code> of Captain’s service in its compose file, then run <code>docker compose up -d</code> there:</p>
      <pre className="mount-line"><span className="muted">{'services:\n  captain:\n    volumes:\n'}</span>{line}</pre>
      <p className="muted small">Add <code>:ro</code> at the end to only view and rebuild it; editing it in Captain needs the folder writable.</p>
    </Dialog>
  );
}

/**
 * Adopt into Compose: a project whose compose files are gone gets a compose.yaml (and .env) written
 * from what its containers run, reviewed here, then put in the stacks folder.
 */
function AdoptProject({ name, onClose, onAdopted, onUnauthorized }) {
  const [preview, setPreview] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [content, setContent] = useState('');
  const [env, setEnv] = useState('');
  const [check, setCheck] = useState(null);
  const [busy, setBusy] = useState(false);
  const area = useRef(null);

  useEffect(() => {
    api.composeAdoptPreview(name).then((p) => { setPreview(p); setContent(p.compose); setEnv(p.env); }, (e) => {
      if (e instanceof UnauthorizedError) onUnauthorized?.();
      else setLoadError(e.message);
    });
  }, [name, onUnauthorized]);

  const dirty = Boolean(preview) && (content !== preview.compose || env !== preview.env);
  const close = () => {
    if (dirty && !window.confirm('Discard your changes to this file?')) return;
    onClose();
  };
  const submit = async ({ dryRun = false, deploy = false }) => {
    setBusy(true);
    setCheck(null);
    try {
      const r = await api.composeAdopt(name, { content, env, dryRun, deploy });
      if (dryRun) setCheck({ ok: true, warnings: r.warnings || [] });
      else onAdopted(r, name);
    } catch (e) {
      if (e instanceof UnauthorizedError) return onUnauthorized?.();
      setCheck({ ok: false, error: e.message, line: e.line });
      if (e.line) goToLine(area.current, e.line);
    } finally {
      setBusy(false);
    }
    return undefined;
  };

  const can = preview?.canAdopt && !busy;
  return (
    <Drawer title={`Adopt ${name} into Compose`} wide onClose={close}
      subtitle={preview?.dir ? <>a compose file written from its containers, in <code>{preview.dir}</code></> : 'a compose file written from its containers'} foot={preview && <>
      <button className="btn" onClick={close}>Cancel</button>
      <button className="btn" disabled={!can} onClick={() => submit({ dryRun: true })} title="Run docker compose config on it (Ctrl+S)">
        {busy ? 'Checking…' : 'Check'}
      </button>
      <button className="btn" disabled={!can} onClick={() => submit({})} title="Write the files; the containers keep running as they are">Adopt</button>
      <button className="btn btn-main" disabled={!can} onClick={() => submit({ deploy: true })} title="Write the files, then run docker compose up -d">
        Adopt and deploy
      </button>
    </>}>
      <div className="compose-new">
        {loadError && <p className="banner" role="alert">{loadError}</p>}
        {!preview && !loadError && <p className="muted">Reading its containers…</p>}
        {preview && (
          <>
            <p className="small">
              {preview.from ? <>Its compose files were in <code>{preview.from}</code> and are gone. </> : 'Its containers don’t record their compose files. '}
              Captain wrote this from what {preview.containers.length === 1 ? 'its container runs' : `its ${preview.containers.length} containers run`}
              {' '}({preview.containers.map((c) => c.name).join(', ')}): the image, settings, ports, volumes and networks, with
              its environment in <code>.env</code>. Volumes and networks keep their names, so the data stays.
            </p>
            {preview.notes.length > 0 && (
              <div className="compose-note warn">
                <b>Worth a look</b>
                <ul className="adopt-notes">{preview.notes.map((n) => <li key={n}>{n}</li>)}</ul>
              </div>
            )}
            {preview.reason && <div className="compose-note"><b>Can’t adopt here</b><span>{preview.reason}</span></div>}

            <h3 className="compose-sub">compose.yaml</h3>
            <CodeArea value={content} onChange={(t) => { setContent(t); setCheck(null); }} markLine={check?.line || null}
              areaRef={area} onSaveKey={() => can && submit({ dryRun: true })} label={`compose.yaml for ${name}`} />

            <h3 className="compose-sub">.env <span className="muted small">its environment values, such as tokens: written only readable by its owner</span></h3>
            <CodeArea value={env} onChange={(t) => { setEnv(t); setCheck(null); }} label={`.env for ${name}`} className="short" />

            {check && (check.ok ? (
              <p className="ok-text small compose-check" role="status">
                docker compose config accepts it.{check.warnings.length ? ` Warnings: ${check.warnings.join(' ')}` : ''}
              </p>
            ) : (
              <div className="banner compose-err" role="alert">
                <pre>{check.error}</pre>
                {check.line && <button className="btn btn-sm" onClick={() => goToLine(area.current, check.line)}>Go to line {check.line}</button>}
              </div>
            ))}

            <p className="muted small">
              Nothing is written until docker compose config accepts the file. <b>Adopt and deploy</b> runs <code>docker compose up -d</code>:
              Compose takes over the containers, and recreates any whose settings differ from the file (a short restart).
              Afterwards the project is edited, rebuilt and patched like any other.
            </p>
          </>
        )}
      </div>
    </Drawer>
  );
}

/** Shows what goes (containers, volumes, the folder) and needs the name typed before deleting. */
function DeleteDialog({ name, onClose, onDeleted, onUnauthorized }) {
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
    <Dialog label={`Delete project ${name}`} title={`Delete ${name}`} busy={busy} onClose={onClose} foot={<>
      <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
      <button className="btn btn-danger" disabled={!preview || preview.reason || typed !== name || busy} onClick={doDelete}>
        {busy ? 'Deleting…' : volumes ? 'Delete project and volumes' : 'Delete project'}
      </button>
    </>}>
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
    </Dialog>
  );
}
