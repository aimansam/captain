import { useCallback, useEffect, useRef, useState } from 'react';
import { api, UnauthorizedError } from '../../api.js';
import { usePolling } from '../../hooks/usePolling.js';
import Dialog from '../layout/Dialog.jsx';
import Section from '../layout/Section.jsx';
import Switch from '../layout/Switch.jsx';
import Field from './Field.jsx';
import { ReviewDiff } from '../compose/ComposeEditor.jsx';
import {
  BIND_CHOICES, addressFor, containerBody, containerDirty, containerForm, stacksSummary,
} from '../../settings.js';

const GIVE_UP_MS = 5 * 60_000;
// The certificate also covers the address this page is open at: inside its container, Captain
// can't see the host's addresses.
const withHost = (body) => ({ ...body, browserHost: window.location.hostname });

const MODES = [['auto', 'All found'], ['chosen', 'Only these'], ['none', 'None']];

function Projects({ info, form, set, disabled }) {
  const [adding, setAdding] = useState('');
  const known = [...new Set([...info.detected, ...form.chosen])].sort();
  const toggle = (d) => set({ chosen: form.chosen.includes(d) ? form.chosen.filter((x) => x !== d) : [...form.chosen, d] });
  const add = (e) => {
    e.preventDefault();
    const d = adding.trim().replace(/\/+$/, '');
    if (d && !form.chosen.includes(d)) set({ chosen: [...form.chosen, d] });
    setAdding('');
  };
  return (
    <>
      <div className="seg plain" role="group" aria-label="Projects">
        {MODES.map(([k, label]) => (
          <button key={k} type="button" className={form.stacksMode === k ? 'active' : ''} aria-pressed={form.stacksMode === k}
            disabled={disabled} onClick={() => set({ stacksMode: k })}>{label}</button>
        ))}
      </div>
      {form.stacksMode === 'auto' && (
        info.detected.length ? (
          <>
            <ul className="cfg-list">{info.detected.map((d) => <li key={d}><code>{d}</code></li>)}</ul>
            <p className="muted small">Projects added later are picked up when these settings are applied again.</p>
          </>
        ) : <p className="muted small">No compose projects found yet.</p>
      )}
      {form.stacksMode === 'chosen' && (
        <div className="cfg-list">
          {known.map((d) => (
            <label key={d}>
              <input type="checkbox" checked={form.chosen.includes(d)} disabled={disabled} onChange={() => toggle(d)} />
              <code>{d}</code>{!info.detected.includes(d) && <span className="muted small">no containers now</span>}
            </label>
          ))}
          <form className="cfg-add" onSubmit={add}>
            <input placeholder="/path/to/project" value={adding} disabled={disabled} onChange={(e) => setAdding(e.target.value)} aria-label="Add a folder" />
            <button className="btn" type="submit" disabled={disabled || !adding.trim()}>Add</button>
          </form>
        </div>
      )}
    </>
  );
}

/** Port, address, mounted projects, stacks folder and compose editing: shared with the setup wizard. */
export function ContainerFields({ info, form, setForm, disabled, only = null }) {
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const show = (k) => !only || only.includes(k);
  return (
    <>
      {show('address') && (
        <>
          <Field id="cfg-port" label="Port" help="On the host.">
            <input id="cfg-port" type="number" min={1} max={65535} className="num" value={form.port} disabled={disabled}
              onChange={(e) => set({ port: e.target.value })} />
          </Field>
          <Field id="cfg-bind" label="Listen on" help="The host’s addresses Captain answers on.">
            <select id="cfg-bind" value={form.bindChoice} disabled={disabled} onChange={(e) => set({ bindChoice: e.target.value })}>
              {BIND_CHOICES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </select>
            {form.bindChoice === 'custom' && (
              <input placeholder="for example 192.168.1.10" value={form.bindCustom} disabled={disabled}
                onChange={(e) => set({ bindCustom: e.target.value })} aria-label="Address to listen on" />
            )}
          </Field>
          <Field id="cfg-https" label="Serve HTTPS" flip help="With Captain’s own certificate. Browsers ask once to trust it: see Access.">
            <Switch id="cfg-https" checked={form.https} disabled={disabled} onChange={(https) => set({ https })} />
          </Field>
        </>
      )}
      {show('projects') && (
        <Field label="Projects Captain can see" help="Their folders are mounted into Captain, so it can rebuild them.">
          <Projects info={info} form={form} set={set} disabled={disabled} />
        </Field>
      )}
      {show('stacks') && (
        <>
          <Field id="cfg-root" label="Stacks folder" help="Where the Compose page creates new projects. Empty: none.">
            <input id="cfg-root" className="wide" placeholder="/srv/stacks" value={form.composeRoot} disabled={disabled}
              onChange={(e) => set({ composeRoot: e.target.value })} />
          </Field>
          <Field id="cfg-edit" label="Edit compose files and create projects" flip help="Mounts the folders writable.">
            <Switch id="cfg-edit" checked={form.composeEdit} disabled={disabled || info.config.readOnly} onChange={(composeEdit) => set({ composeEdit })} />
          </Field>
        </>
      )}
    </>
  );
}

/** The reviewed change: what .env and the compose file become, then Apply. */
export function ReviewContainer({ body, onClose, onStarted, demo }) {
  const [p, setP] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.containerSettingsPreview(withHost(body)).then(setP, (e) => setError(e.message));
  }, [body]);
  const apply = async () => {
    setBusy(true);
    setError('');
    try {
      onStarted(await api.containerSettingsApply({ ...withHost(body), hash: p.hash }), p);
    } catch (e) { setError(e.message); setBusy(false); }
  };
  const next = p && addressFor({ protocol: window.location.protocol, hostname: window.location.hostname, ...p.to });
  return (
    <Dialog label="Review Captain’s new container settings" wide busy={busy} onClose={onClose} foot={<>
      <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
      <button className="btn btn-main" onClick={apply} disabled={!p || p.nothing || busy}>{busy ? 'Starting…' : 'Apply and restart Captain'}</button>
    </>}>
      {!p && !error && <p className="muted">Working out the change…</p>}
      {p && (
        <>
          {p.nothing ? <p>Nothing would change.</p> : (
            <>
              <p>Captain writes <code>{p.envFile}</code> and <code>{p.composeFile}</code> as <code>install.sh</code> would, keeping a copy of each, then recreates itself from the same image. If it isn’t healthy within 90 seconds, both copies are put back.</p>
              {p.changes.length > 0 && (
                <ul className="cfg-changes small">
                  {p.changes.map((c) => <li key={c.key}><code>{c.key}</code> {c.from ? <code>{c.from}</code> : <i className="muted">empty</i>} → {c.to ? <code>{c.to}</code> : <i className="muted">empty</i>}</li>)}
                </ul>
              )}
              {p.missing.length > 0 && <p className="banner">Not on this host, so not mounted: {p.missing.map((d) => <code key={d}>{d} </code>)}</p>}
              {p.addressChanged && (
                <p className="note">
                  Captain moves to <b>{next}</b>{demo ? ' (the demo stays where it is)' : ''}. Open it there and press <b>Keep</b> within 3 minutes;
                  otherwise Captain goes back to the current settings by itself, so a wrong address can’t lock you out.
                </p>
              )}
              <div className="group-head"><h3>Compose file</h3></div>
              {p.before === p.after
                ? <p className="muted small">Stays as it is: it reads the port and address from <code>.env</code>.</p>
                : <ReviewDiff before={p.before} after={p.after} />}
            </>
          )}
        </>
      )}
      {error && <p className="banner" role="alert">{error}</p>}
    </Dialog>
  );
}

/** Follows Captain through its restart with the new settings. */
export function FollowRestart({ started, onDone, onUnauthorized }) {
  const [phase, setPhase] = useState('restarting');
  const [result, setResult] = useState(null);
  const at = useRef(Date.now());
  const poll = useCallback(async () => {
    if (phase !== 'restarting') return;
    try {
      const info = await api.containerSettings();
      const r = info.lastResult;
      if (r && r.at > (started.prevAt || 0)) {
        setResult(r);
        if (r.status !== 'applied') setPhase('failed');
        else if (started.addressChanged) setPhase('confirm');
        else { setPhase('done'); window.location.reload(); }
      }
    } catch (e) {
      if (e instanceof UnauthorizedError) { onUnauthorized?.(); return; }
      // Down while it restarts.
    }
    if (Date.now() - at.current > GIVE_UP_MS) setPhase((p) => (p === 'restarting' ? 'lost' : p));
  }, [phase, started, onUnauthorized]);
  usePolling(poll, 2000);
  const next = addressFor({ protocol: window.location.protocol, hostname: window.location.hostname, ...started.to });
  return (
    <div className="cfg-follow" role="status">
      {phase === 'restarting' && (
        started.addressChanged && !started.demo
          ? <p>Captain is restarting at <a href={next}><b>{next}</b></a>. Open it there and press <b>Keep</b> within 3 minutes, or it goes back to the current settings by itself.</p>
          : <p>Captain is restarting with its new settings… this page reloads when it answers again.</p>
      )}
      {phase === 'confirm' && <p>Applied. Confirm the new address in the banner at the top within 3 minutes.</p>}
      {phase === 'failed' && <p className="banner">The new settings didn’t work: {result?.detail || 'see Activity'}. The previous ones are back.</p>}
      {phase === 'lost' && <p className="banner">Captain hasn’t answered for 5 minutes. On the host, <code>docker ps -a</code> and <code>docker logs captain-self-update</code> show what happened.</p>}
      {phase !== 'restarting' && <button className="btn btn-sm" onClick={onDone}>Close</button>}
    </div>
  );
}

/** Captain's own container settings, changed by recreating it. */
export default function ContainerPanel({ readOnly, demo, onUnauthorized, onApplied }) {
  const [info, setInfo] = useState(null);
  const [error, setError] = useState('');
  const [form, setForm] = useState(null);
  const [review, setReview] = useState(null);
  const [started, setStarted] = useState(null);
  const load = useCallback(async () => {
    try {
      const i = await api.containerSettings();
      setInfo(i);
      if (i.available) setForm(containerForm(i.config, i.detected));
      setError('');
    } catch (e) {
      if (e instanceof UnauthorizedError) onUnauthorized?.();
      else setError(e.message);
    }
  }, [onUnauthorized]);
  useEffect(() => { load(); }, [load]);

  const blocked = readOnly || Boolean(info?.confirm) || info?.applying;
  return (
    <div id="settings-container">
    <Section title="Captain’s container" className="set-sec" hint="Fixed when Captain’s container is made, so applying a change restarts Captain.">
      {error && <p className="banner" role="alert">{error}</p>}
      {!info && !error && <p className="muted">Loading…</p>}
      {info && !info.available && (
        <p>{info.reason} Edit <code>PORT</code>, <code>BIND</code>, <code>STACKS</code> and <code>COMPOSE_ROOT</code> in Captain’s <code>.env</code> and run <code>install.sh</code> again, or change the compose file by hand.</p>
      )}
      {info?.available && form && (
        <>
          <p className="muted small">
            Now: {info.config.https ? 'https' : 'http'} on port <code>{info.config.port}</code>{info.config.bind ? <> on <code>{info.config.bind}</code></> : ' on every address'}, projects: {stacksSummary(info.config.stacks, info.detected)}
            {info.mounted.length > 0 && <> ({info.mounted.map((m) => m.path).join(', ')} mounted{info.mounted.every((m) => !m.rw) ? ' read-only' : ''})</>}.
          </p>
          <ContainerFields info={info} form={form} setForm={setForm} disabled={blocked || Boolean(started)} />
          {info.confirm && <p className="note small">A change is waiting to be confirmed: see the banner at the top.</p>}
          {started ? (
            <FollowRestart started={started} onUnauthorized={onUnauthorized} onDone={() => { setStarted(null); load(); onApplied?.(); }} />
          ) : (
            <div className="cfg-actions">
              <button className="btn" disabled={!containerDirty(form, info.config, info.detected)} onClick={() => setForm(containerForm(info.config, info.detected))}>Discard</button>
              <button className="btn btn-main" disabled={blocked || !containerDirty(form, info.config, info.detected)} onClick={() => setReview(containerBody(form))}>Review change…</button>
            </div>
          )}
          {info.lastResult && !started && (
            <p className="muted small">
              Last change {new Date(info.lastResult.at).toLocaleString()}: {info.lastResult.status === 'applied' ? (info.lastResult.undo ? 'went back to the previous settings' : 'applied') : `didn’t work (${info.lastResult.detail})`}.
            </p>
          )}
        </>
      )}
      {review && (
        <ReviewContainer body={review} demo={demo} onClose={() => setReview(null)}
          onStarted={(r, p) => {
            setReview(null);
            setStarted({ ...r, to: p.to, demo, prevAt: info.lastResult?.at || 0 });
            onApplied?.();
          }} />
      )}
    </Section>
    </div>
  );
}
