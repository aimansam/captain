import { useState } from 'react';
import { api } from '../../api.js';
import { useAccess } from '../../hooks/useAccess.js';
import CopyButton from '../layout/CopyButton.jsx';
import { Diff } from './Remedy.jsx';

// How to put a patched copy to use: a compose override, or recreating a plain container.
export function UsePatched({ output, apply }) {
  const override = (services) => [
    'services:',
    ...services.flatMap((s) => [`  ${s}:`, `    image: ${output}`, '    pull_policy: never']),
  ].join('\n');
  const isOverride = (f) => /override\.ya?ml$/i.test(f);
  const isDefaultName = (f) => /^(docker-)?compose\.ya?ml$/i.test(f);
  const overrideName = (base) => (base || 'docker-compose.yml').replace(/(\.ya?ml)$/i, '.override$1');
  const projects = apply.projects.map((p) => {
    const services = p.services?.length ? p.services : null;
    if (!services || !p.dir) return { project: p.project, snippet: null };
    const existing = p.files.find(isOverride);
    const base = (p.files.find((f) => !isOverride(f)) || p.files[0] || 'docker-compose.yml').split('/').pop();
    return {
      project: p.project,
      dir: p.dir,
      base,
      custom: !existing && !isDefaultName(base),
      file: existing ? existing.split('/').pop() : overrideName(base),
      existing: Boolean(existing),
      snippet: override(services),
    };
  });
  return (
    <div className="small use-patched">
      {projects.map((p) => (p.snippet ? (
        <div key={p.project}>
          <p className="muted">
            In {p.project}: add this to <code>{p.file}</code> in <code>{p.dir}</code>
            {p.existing
              ? ', then Rebuild.'
              : p.custom
                ? <>, then run <code>docker compose -f {p.base} -f {p.file} up -d</code> there.</>
                : <>, then run <code>docker compose up -d</code> there.</>}
          </p>
          <Diff lines={p.snippet.split('\n').map((s) => ({ t: 'add', s }))} copy={p.snippet} />
        </div>
      ) : (
        <p key={p.project}>
          <span className="muted">In {p.project}: change the service's image line, then Rebuild: </span>
          <code>image: {output}</code> <CopyButton text={`image: ${output}`} />
        </p>
      )))}
      {apply.standalone.length > 0 && (
        <p className="muted">Recreate {apply.standalone.join(', ')} from <code>{output}</code> with the same options.</p>
      )}
      <p className="muted">
        The copy exists only on this host, so <code>pull_policy: never</code> keeps compose from trying to pull it.
        When the original tag gets a newer build, update, patch again, and remove the override to go back.
      </p>
    </div>
  );
}

// Point the tags the containers use at the patched copy, then recreate those compose services.
export function ApplyPatchedButton({ imageId, source, onLog, label }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const go = async () => {
    setBusy(true);
    setError('');
    setMsg('');
    try {
      const r = await api.securityApply(imageId, source);
      const extra = [...(r.manual || []), ...(r.standalone || [])];
      if (r.jobId) {
        setMsg(`Retagged ${r.tagged.join(', ')}; recreating ${r.projects.join(', ')}.`);
        onLog?.(r.jobId, label);
      } else {
        setMsg(`Retagged ${r.tagged.join(', ')}.${extra.length ? ` Recreate ${extra.join(', ')} to use it.` : ''}`);
      }
    } catch (e) {
      setError(e.message);
    }
    setBusy(false);
  };
  return (
    <div className="apply">
      <button className="btn btn-main btn-sm" disabled={busy} onClick={go}>{busy ? 'Switching…' : label}</button>
      {msg && <span className="muted small"> {msg}</span>}
      {error && <p className="banner">{error}</p>}
    </div>
  );
}

// Undo a patched-copy switch: put the original image back on the tags and recreate the services.
export function RevertButton({ imageId, onLog }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const go = async () => {
    setBusy(true);
    setError('');
    setMsg('');
    try {
      const r = await api.securityRevert(imageId);
      const extra = [...(r.manual || []), ...(r.standalone || [])];
      if (r.jobId) {
        setMsg(`Restored ${r.reverted.join(', ')}; recreating ${r.projects.join(', ')}.`);
        onLog?.(r.jobId, 'Revert to original image');
      } else {
        setMsg(`Restored ${r.reverted.join(', ')}.${extra.length ? ` Recreate ${extra.join(', ')} to use it.` : ''}`);
      }
    } catch (e) {
      setError(e.message);
    }
    setBusy(false);
  };
  return (
    <div className="apply">
      <button className="btn btn-main btn-sm" disabled={busy} onClick={go}>{busy ? 'Reverting…' : 'Revert to original image'}</button>
      {msg && <span className="muted small"> {msg}</span>}
      {error && <p className="banner">{error}</p>}
    </div>
  );
}

/** Patch the image's system packages with copa and app libraries in a build, and what that did. */
export function PatchBox({ detail, readOnly, onPatch, onLog }) {
  const { readOnly: captainReadOnly } = useAccess();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [autoApply, setAutoApply] = useState(true);
  const p = detail.patch;
  if (!p) return null;
  const r = p.result;
  const osOk = Boolean(p.available && p.plan?.ok);
  const appOk = Boolean(p.appPlan?.ok);
  const canPatch = osOk || appOk;
  const output = osOk ? p.plan.output : p.appPlan?.output;
  const source = r?.appPatch?.status === 'done' || !osOk ? 'app' : 'os';
  const start = async () => {
    setBusy(true);
    try { await onPatch(autoApply); setError(''); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  const log = r?.jobId && r.jobAvailable !== false && <button className="link small" onClick={() => onLog(r.jobId, `Patch ${r.output}`)}>log</button>;
  const applyLog = r?.applyJobId && r.applyJobAvailable !== false && <button className="link small" onClick={() => onLog(r.applyJobId, `Switch to ${r.output}`)}>switch log</button>;
  const appBuilding = r?.status === 'done' && r.appPatch?.status === 'running';
  const scanning = r?.status === 'done' && (!r.scan || r.scan.status === 'queued' || r.scan.status === 'scanning');
  const applying = r?.status === 'done' && r.autoApply && !r.applyDone && !r.applyError;
  const patchLabel = osOk && appOk
    ? `Patch ${p.plan.fixable} system + ${p.appPlan.fixable} app findings`
    : osOk
      ? `Patch ${p.plan.fixable} fixable ${p.plan.fixable === 1 ? 'finding' : 'findings'}`
      : `Patch ${p.appPlan?.fixable ?? 0} fixable app ${p.appPlan?.fixable === 1 ? 'finding' : 'findings'}`;
  const description = osOk && appOk
    ? (
      <>
        Upgrades every outdated system package with copa, stacks the app library upgrades on top, and saves the result
        as <code>{output}</code>. The original image stays as it is.
      </>
    )
    : osOk
      ? (
        <>
          Upgrades every outdated system package in a new layer and saves the result as <code>{output}</code>,
          without a Dockerfile. The original image stays as it is. App libraries aren't touched.
        </>
      )
      : (
        <>
          Builds a patched copy with the app library upgrades and saves it as <code>{output}</code>. The original
          image stays as it is.
        </>
      );

  let body;
  if (r?.status === 'queued') {
    body = <p className="status-line small"><span className="spinner" />Queued to patch into <code>{r.output}</code>…</p>;
  } else if (r?.status === 'running') {
    body = <p className="status-line small"><span className="spinner" />Patching into <code>{r.output}</code>… {log}</p>;
  } else if (r?.status === 'failed') {
    body = <p className="small"><span className="err-text wrap">{r.error}</span> {log}</p>;
  } else if (appBuilding) {
    body = <p className="status-line small"><span className="spinner" />Building the app patch on top of the system patch… {log}</p>;
  } else if (scanning) {
    body = <p className="status-line small"><span className="spinner" />Patched. Scanning <code>{r.output}</code>… {log}</p>;
  } else if (r?.status === 'done' && r.fixed) {
    body = (
      <>
        <p className="small">
          <code>{r.output}</code>:{' '}
          <b className="ok-text">fixes {r.fixed.total}</b>
          {(r.fixed.critical || r.fixed.high) ? ` (${[r.fixed.critical && `${r.fixed.critical} critical`, r.fixed.high && `${r.fixed.high} high`].filter(Boolean).join(', ')})` : ''}
          <span className="muted"> · {r.remaining} remain</span>
          {r.added.total > 0 && <span className="bad-text"> · {r.added.total} new</span>} · {log}
        </p>
        {applying
          ? <p className="status-line small"><span className="spinner" />Switching to <code>{r.output}</code>… {applyLog}</p>
          : r.applyDone
            ? (
              <p className="small ok-text">
                Switched to <code>{r.output}</code>
                {(r.applyManual?.length || r.applyStandalone?.length)
                  ? `, but recreate ${[
                    ...(r.applyManual || []).map((p) => {
                      const b = (r.applyBlocked || []).find((x) => x.project === p);
                      return b ? `${p} (${b.reason})` : p;
                    }),
                    ...(r.applyStandalone || []).map((c) => `${c} (standalone container)`),
                  ].join('; ')} manually to use it.`
                  : '.'} {applyLog}
              </p>
            )
            : <UsePatched output={r.output} apply={detail.apply} />}
        {r.applyError && (
          <p className="banner">Couldn't switch automatically: {r.applyError}. Use the button below to switch manually.</p>
        )}
        {r.appPatchError && (
          <p className="banner">Patched, but the app patch failed: {r.appPatchError}.</p>
        )}
        {r.appPatch?.status === 'done' && (
          <p className="small ok-text">
            {r.applyDone
              ? 'App patch built and switched on top of the system patch.'
              : 'App patch built on top of the system patch; switch to the patched copy to use it.'}
          </p>
        )}
      </>
    );
  } else if (r?.status === 'done') {
    body = <p className="small"><span className="err-text wrap">Patched, but the copy couldn't be scanned{r.scan?.error ? `: ${r.scan.error}` : ''}.</span> {log}</p>;
  }

  return (
    <div className="patch-box">
      <h4>Patch image</h4>
      {body || (
        !canPatch
          ? <p className="muted small">{p.appBlocked || (!p.available && p.plan?.ok ? p.reason : (p.plan?.reason || p.reason))}</p>
          : (
            <>
              <p className="small muted">{description}</p>
              {readOnly
                ? <p className="muted small">{captainReadOnly ? 'Read-only mode: patching is off.' : 'An operator or an admin can patch this.'}</p>
                : (
                  <>
                    <button className="btn btn-main btn-sm" disabled={busy} onClick={start}>{patchLabel}</button>
                    <label className="opt inline small patch-switch">
                      <input type="checkbox" checked={autoApply} onChange={() => setAutoApply(!autoApply)} />
                      Switch to the patched copy automatically
                    </label>
                  </>
                )}
            </>
          )
      )}
      {r?.status === 'done' && !readOnly && detail.imageId && !r.applyDone && !applying && (
        <ApplyPatchedButton
          imageId={detail.imageId}
          source={source}
          onLog={onLog}
          label="Switch to patched copy (retag + recreate)"
        />
      )}
      {r && !['queued', 'running'].includes(r.status) && !scanning && !appBuilding && canPatch && !readOnly && (
        <button className="link small" disabled={busy} onClick={start}>Patch again</button>
      )}
      {error && <p className="banner">{error}</p>}
    </div>
  );
}
