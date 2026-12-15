import { useCallback, useEffect, useState } from 'react';
import { ago, api } from '../api.js';
import { CopyButton, Diff } from './Remedy.jsx';

const SEV_SHORT = ['critical', 'high', 'medium', 'low'];
const LEVEL = { patch: 'patch release', minor: 'minor version', major: 'major version' };

// "4 critical, 3 high" from a tally, worst first, at most two parts.
const worst = (t) => SEV_SHORT.filter((k) => t[k]).slice(0, 2).map((k) => `${t[k]} ${k}`).join(', ');

function SevDot({ severity }) {
  const s = severity.toLowerCase();
  return <span className={`sev ${s === 'critical' ? 'high' : s}`}>{s}</span>;
}

export function ScanChanges({ changes }) {
  const [open, setOpen] = useState(false);
  if (!changes) return null;
  const { fixed, added } = changes;
  const what = changes.sameImage ? 'the previous scan of this image' : 'the image these containers ran before';
  return (
    <div className="fixp-sec">
      <h3>Since the previous scan <span className="muted small">({ago(changes.since)})</span></h3>
      {!fixed.total && !added.total ? (
        <p className="muted small">Nothing fixed and nothing new compared with {what}.</p>
      ) : (
        <>
          <p className="small">
            {fixed.total > 0 && <><b className="ok-text">{fixed.total} fixed</b>{worst(fixed) && ` (${worst(fixed)})`}</>}
            {fixed.total > 0 && added.total > 0 && ' · '}
            {added.total > 0 && (
              <><b className="bad-text">{added.total} new</b>{worst(added) && ` (${worst(added)})`}
                {changes.sameImage && <span className="muted">: newly published for software already in the image</span>}</>
            )}
            <span className="muted"> compared with {what}. </span>
            <button className="link small" onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Show which'}</button>
          </p>
          {open && (
            <ul className="mini-list">
              {fixed.sample.map((v) => <li key={`f${v.id}${v.pkg}`}><span className="ok-text">fixed</span> <SevDot severity={v.severity} /> {v.id} <span className="muted">{v.pkg}</span></li>)}
              {added.sample.map((v) => <li key={`a${v.id}${v.pkg}`}><span className="bad-text">new</span> <SevDot severity={v.severity} /> {v.id} <span className="muted">{v.pkg}</span></li>)}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

function CompareResult({ c, available, onCompare }) {
  if (c.status === 'never') {
    return (
      <button className="ghost small-btn" disabled={!available} onClick={() => onCompare(c.tag)} title="Scans it from the registry without pulling it into Docker">
        Scan to compare
      </button>
    );
  }
  if (c.status === 'queued' || c.status === 'scanning') {
    return <span className="status-line small"><span className="spinner" />Scanning from the registry…</span>;
  }
  if (c.status === 'error') return <span className="err-text" title={c.error}>Couldn't scan: {c.error}</span>;
  if (!c.fixed) {
    return (
      <span className="small">
        <b>{c.total} {c.total === 1 ? 'finding' : 'findings'}</b>
        <span className="muted"> · scan the image in use to see what this fixes</span>
      </span>
    );
  }
  return (
    <span className="small">
      {c.fixed.total ? <><b className="ok-text">Fixes {c.fixed.total}</b>{worst(c.fixed) && ` (${worst(c.fixed)})`}</> : <b>Fixes none</b>}
      <span className="muted"> · {c.remaining} remain</span>
      {c.added.total > 0 && <span className="bad-text"> · {c.added.total} new</span>}
    </span>
  );
}

// How to get the newer build of the same tag onto the containers.
function ApplyBuild({ apply, refName, onRebuild, pull = true }) {
  return (
    <div className="apply">
      {apply.projects.map((p) => (
        <div key={p.project}>
          {p.self ? (
            <span className="muted small">Captain itself: re-run the install script, or <code>docker compose pull</code> where you started it.</span>
          ) : p.rebuildable ? (
            <button className="small-btn" onClick={() => onRebuild(p.project, pull)}>{pull ? 'Update' : 'Recreate'} {p.project}</button>
          ) : (
            <span className="small">
              <code>docker compose pull && docker compose up -d</code> <CopyButton text="docker compose pull && docker compose up -d" />
              <span className="muted"> in {p.dir || `project ${p.project}`}</span>
            </span>
          )}
        </div>
      ))}
      {apply.standalone.length > 0 && (
        <div className="small">
          {pull && <><code>docker pull {refName}</code> <CopyButton text={`docker pull ${refName}`} />, then </>}
          <span className="muted">recreate {apply.standalone.join(', ')} with the same options.</span>
        </div>
      )}
    </div>
  );
}

export function UpdateSection({ image, detail, available, readOnly, onCheck, onCompare, onRebuild }) {
  const u = detail.update;
  if (!image.ref) {
    return <p className="muted small">This image has no tag, so there's nothing to look up. Rebuild it from an updated base image.</p>;
  }
  if (!u || u.status === 'never') {
    return (
      <p className="small">
        <span className="muted">See whether a newer build or version of <code>{image.ref}</code> fixes these. </span>
        <button className="ghost small-btn" onClick={onCheck}>Check for updates</button>
      </p>
    );
  }
  if (u.status === 'checking') return <p className="status-line small"><span className="spinner" />Asking the registry…</p>;
  if (u.status === 'error') {
    return <p className="small"><span className="err-text wrap">Couldn't check: {u.error}</span> <button className="link small" onClick={onCheck}>Try again</button></p>;
  }
  if (u.inRegistry === false) {
    return (
      <p className="small muted">
        Not in a public registry: it was probably built here (or comes from a private registry). Rebuild it from an
        updated base image; its packages to upgrade show what that would fix.
      </p>
    );
  }
  const compares = u.compares || [];
  const backups = detail.apply?.backups || [];
  const levelOf = (tag) => Object.entries(u.candidates || {}).find(([, t]) => t === tag)?.[0];
  return (
    <>
      {backups.length > 0 && (compares.length > 0 || u.pulledNotRunning) && (
        <p className="muted small">
          Before updating, back up its data:{' '}
          {backups.slice(0, 5).map((b, i) => (
            <span key={`${b.type}:${b.label}`}>
              {i > 0 && ', '}<code>{b.label}</code>{b.type === 'volume' ? ' (volume)' : ''}
            </span>
          ))}
          {backups.length > 5 && ` +${backups.length - 5} more`}.
        </p>
      )}
      {u.pulledNotRunning && (
        <div className="upd-row">
          <div className="upd-what"><b>Newer build already pulled</b><span className="muted small">the containers still run this one</span></div>
          <div />
          {!readOnly && <ApplyBuild apply={detail.apply} refName={u.ref} onRebuild={onRebuild} pull={false} />}
        </div>
      )}
      {compares.length === 0 && !u.pulledNotRunning && (
        <p className="small">
          <span className="ok-text">Up to date.</span>
          <span className="muted"> <code>{u.ref}</code> is the newest build{u.tagsError ? '' : ', and no newer version of this tag line was found'}. Checked {ago(u.checkedAt)}. </span>
          <button className="link small" onClick={onCheck}>Check again</button>
        </p>
      )}
      {compares.map((c) => {
        const sameTag = c.tag === u.tag;
        const level = levelOf(c.tag);
        const line = `image: ${u.name}:${c.tag}`;
        return (
          <div key={c.tag} className="upd-row">
            <div className="upd-what">
              <b>{sameTag ? `Newer build of ${c.tag}` : `${u.name}:${c.tag}`}</b>
              <span className="muted small">{sameTag ? 'same tag, rebuilt upstream' : LEVEL[level] || 'newer version'}</span>
            </div>
            <div><CompareResult c={c} available={available} onCompare={onCompare} /></div>
            <div className="apply">
              {sameTag ? (
                readOnly ? <span className="muted small">Read-only mode</span> : <ApplyBuild apply={detail.apply} refName={u.ref} onRebuild={onRebuild} />
              ) : detail.apply.projects.length ? (
                <>
                  <span className="small"><code>{line}</code> <CopyButton text={line} /></span>
                  <span className="muted small">
                    Change the image line in your compose file, then Rebuild.{level === 'major' && ' Major version: read its release notes first (databases usually need a data migration).'}
                  </span>
                  {!readOnly && <ApplyBuild apply={detail.apply} refName={`${u.name}:${c.tag}`} onRebuild={onRebuild} />}
                </>
              ) : (
                <>
                  <span className="small"><code>docker pull {u.name}:{c.tag}</code> <CopyButton text={`docker pull ${u.name}:${c.tag}`} /></span>
                  <span className="muted small">
                    Then recreate {detail.apply.standalone.join(', ')} from it with the same options.{level === 'major' && ' Major version: read its release notes first.'}
                  </span>
                </>
              )}
            </div>
          </div>
        );
      })}
    </>
  );
}

const UPGRADE_CMD = {
  alpine: 'RUN apk upgrade --no-cache',
  debian: 'RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/*',
  ubuntu: 'RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/*',
  redhat: 'RUN dnf upgrade -y && dnf clean all',
  rocky: 'RUN dnf upgrade -y && dnf clean all',
  alma: 'RUN dnf upgrade -y && dnf clean all',
  amazon: 'RUN dnf upgrade -y && dnf clean all',
  'cbl-mariner': 'RUN tdnf upgrade -y && tdnf clean all',
  wolfi: 'RUN apk upgrade --no-cache',
};

function PackageTable({ list }) {
  const [all, setAll] = useState(false);
  const shown = all ? list : list.slice(0, 6);
  return (
    <>
      <table className="tbl pk">
        <thead><tr><th>Package</th><th>Installed</th><th>Upgrade to</th><th>Fixes</th></tr></thead>
        <tbody>
          {shown.map((p) => (
            <tr key={`${p.kind}|${p.pkg}|${p.target || ''}`}>
              <td title={p.target || undefined}>{p.pkg}{p.target && <span className="muted small pk-where"> in {p.target.split('/').slice(-2).join('/')}</span>}</td>
              <td className="num">{p.installed}</td>
              <td className="num">{p.fixedIn}</td>
              <td><SevDot severity={p.worst} /> <span className="muted small">{p.count} {p.count === 1 ? 'finding' : 'findings'}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
      {list.length > 6 && <button className="link small" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${list.length}`}</button>}
    </>
  );
}

const count = (list) => list.reduce((n, p) => n + p.count, 0);

// How to put a patched copy to use: a compose override, or recreating a plain container.
function UsePatched({ output, apply }) {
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
function ApplyPatchedButton({ imageId, source, onLog, label }) {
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
      <button className="small-btn" disabled={busy} onClick={go}>{busy ? 'Switching…' : label}</button>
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
      <button className="small-btn" disabled={busy} onClick={go}>{busy ? 'Reverting…' : 'Revert to original image'}</button>
      {msg && <span className="muted small"> {msg}</span>}
      {error && <p className="banner">{error}</p>}
    </div>
  );
}

/** Patch the image's system packages with copa, and what that did. */
function PatchBox({ detail, readOnly, onPatch, onLog }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [autoApply, setAutoApply] = useState(true);
  const p = detail.patch;
  if (!p) return null;
  const r = p.result;
  const start = async () => {
    setBusy(true);
    try { await onPatch(autoApply); setError(''); } catch (e) { setError(e.message); }
    setBusy(false);
  };
  const log = r?.jobId && r.jobAvailable !== false && <button className="link small" onClick={() => onLog(r.jobId, `Patch ${r.output}`)}>log</button>;
  const applyLog = r?.applyJobId && r.applyJobAvailable !== false && <button className="link small" onClick={() => onLog(r.applyJobId, `Switch to ${r.output}`)}>switch log</button>;
  const scanning = r?.status === 'done' && (!r.scan || r.scan.status === 'queued' || r.scan.status === 'scanning');
  const applying = r?.status === 'done' && r.autoApply && !r.applyDone && !r.applyError;

  let body;
  if (r?.status === 'queued') {
    body = <p className="status-line small"><span className="spinner" />Queued to patch into <code>{r.output}</code>…</p>;
  } else if (r?.status === 'running') {
    body = <p className="status-line small"><span className="spinner" />Patching into <code>{r.output}</code>… {log}</p>;
  } else if (r?.status === 'failed') {
    body = <p className="small"><span className="err-text wrap">{r.error}</span> {log}</p>;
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
          <p className="banner">System patch applied, but the app patch failed: {r.appPatchError}.</p>
        )}
        {r.appPatch?.status === 'done' && (
          <p className="small ok-text">App patch built and switched on top of the system patch.</p>
        )}
      </>
    );
  } else if (r?.status === 'done') {
    body = <p className="small"><span className="err-text wrap">Patched, but the copy couldn't be scanned{r.scan?.error ? `: ${r.scan.error}` : ''}.</span> {log}</p>;
  }

  return (
    <div className="patch-box">
      <h4>Patch with copa</h4>
      {body || (
        !p.available ? <p className="muted small">{p.reason}</p>
          : !p.plan.ok ? <p className="muted small">{p.plan.reason}</p>
            : (
              <>
                <p className="small muted">
                  Upgrades every outdated system package in a new layer and saves the result as <code>{p.plan.output}</code>,
                  without a Dockerfile. The original image stays as it is. App libraries aren't touched.
                </p>
                {readOnly
                  ? <p className="muted small">Read-only mode: patching is off.</p>
                  : (
                    <>
                      <button className="small-btn" disabled={busy} onClick={start}>Patch {p.plan.fixable} fixable {p.plan.fixable === 1 ? 'finding' : 'findings'}</button>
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
          source="os"
          onLog={onLog}
          label="Switch to patched copy (retag + recreate)"
        />
      )}
      {r && !['queued', 'running'].includes(r.status) && !scanning && p.available && p.plan.ok && !readOnly && (
        <button className="link small" disabled={busy} onClick={start}>Patch again</button>
      )}
      {error && <p className="banner">{error}</p>}
    </div>
  );
}

import { appPatchedRef } from '../patchedRef.js';

const majorOf = (v = '') => {
  const m = String(v).replace(/^\d+:/, '').match(/^[^\d]*(\d+)/);
  return m ? m[1] : '';
};
const isMajorBump = (p) => majorOf(p.installed) && majorOf(p.fixedIn) && majorOf(p.installed) !== majorOf(p.fixedIn);

export function Packages({ image, detail, readOnly, onPatch, onLog, onScan, onCheck, onView }) {
  const pk = detail.packages || [];
  const sys = pk.filter((p) => (p.kind || 'os') === 'os');
  const app = pk.filter((p) => p.kind === 'app');
  const os = detail.os;
  const u = detail.update;
  const newerTags = u?.candidates ? Object.values(u.candidates).filter(Boolean) : [];
  const hasNewer = u?.status === 'done' && u.inRegistry !== false && (u.newerBuild || newerTags.length > 0);
  const scanning = image && (image.status === 'scanning' || image.status === 'queued');
  const local = detail.update?.inRegistry === false;
  const cmd = os && UPGRADE_CMD[os.family];
  const appCmds = app.map((p) => p.upgrade?.command).filter(Boolean);
  const appNotes = [...new Set(app.map((p) => p.upgrade?.note).filter(Boolean))];
  const appManagers = new Set(app.map((p) => p.upgrade?.manager).filter(Boolean));
  const appMajor = app.filter((p) => p.upgrade?.command && isMajorBump(p)).map((p) => p.pkg);
  const appNoCmd = app.filter((p) => p.upgrade?.note && !p.upgrade?.command).length;
  const ref = detail.applied?.tags?.[0] || image?.ref || image?.tags?.[0] || null;
  const digestRef = Boolean(ref?.includes('@'));
  const canBuild = ref && !digestRef && appCmds.length > 0 && appCmds.every((c) => !c.includes("'"));
  const appRef = canBuild ? appPatchedRef(ref) : null;
  const appLabel = detail.imageId ? `--label captain.app-patch-base=${detail.imageId} ` : '';
  const appBuild = appRef
    ? `printf '%s\\n' 'FROM ${ref}' ${appCmds.map((c) => `'RUN ${c}'`).join(' ')} | docker build ${appLabel}-t ${appRef} -`
    : null;
  const appCi = appRef
    ? [
      '# Preferred: publish an immutable patched image from CI instead of a local tag.',
      '# Dockerfile.patch:',
      `FROM ${ref}`,
      ...appCmds.map((c) => `RUN ${c}`),
      '',
      '# .github/workflows: copy docs/ci-template.yml from Captain, point build-push-action at',
      '#   file: Dockerfile.patch, and publish an immutable tag/digest to your registry.',
      `# Example output: ${appRef}`,
      '# After CI publishes it, pin the compose image to the new tag/digest and recreate.',
    ].join('\n') : null;
  return (
    <>
      {scanning && (
        <p className="banner">Scanning this image — the lists below are from the previous scan and will refresh when it finishes.</p>
      )}
      {detail.packagesStale && (
        <p className="banner">
          This scan was saved before full package lists;{' '}
          {onScan ? <button className="link small" disabled={scanning} onClick={onScan}>rescan</button> : 'rescan'} to see every fixable package.
        </p>
      )}
      {hasNewer && onView && (
        <p className="banner">
          {u.newerBuild ? `A newer build of ${u.tag} is available` : `Upstream has ${u.name}:${newerTags.join(', ')}`}
          {' — updating usually fixes most of these findings. '}
          <button className="link small" onClick={onView}>Go to Update</button>
        </p>
      )}
      {u?.status === 'never' && (onCheck || onView) && (
        <p className="banner">
          A newer image may fix most of these findings.{' '}
          <button className="link small" onClick={onCheck || onView}>Check for updates</button>
        </p>
      )}
      {u?.status === 'checking' && (
        <p className="muted small"><span className="spinner" /> Checking the registry for a newer image…</p>
      )}
      <div className="fixp-sec">
        <h3>
          System packages
          {sys.length > 0 && <span className="muted small"> {sys.length} {sys.length === 1 ? 'package fixes' : 'packages fix'} {count(sys)} {count(sys) === 1 ? 'finding' : 'findings'}</span>}
        </h3>
        {os && (
          <p className="small">
            <span className="muted">Base system: </span>{os.family} {os.name}
            {os.eosl && <span className="bad-text"> · end of life: it gets no more security fixes, so move to a newer base image</span>}
          </p>
        )}
        {sys.length === 0 ? (
          <p className="muted small">No system package has a fixed version yet.</p>
        ) : (
          <>
            <PackageTable list={sys} />
            <p className="muted small">
              {local
                ? 'Fix these by rebuilding on an updated base image, or by upgrading packages in the Dockerfile:'
                : 'A newer build or version (see Update) usually fixes these. If there is none yet, patch the image:'}
              {local && cmd && <> <code>{cmd}</code> <CopyButton text={cmd} /></>}
            </p>
          </>
        )}
        <PatchBox detail={detail} readOnly={readOnly} onPatch={onPatch} onLog={onLog} />
      </div>

      {app.length > 0 && (
        <div className="fixp-sec">
          <h3>
            App libraries
            <span className="muted small"> {app.length} {app.length === 1 ? 'library fixes' : 'libraries fix'} {count(app)} {count(app) === 1 ? 'finding' : 'findings'}</span>
          </h3>
          <PackageTable list={app} />
          {appCmds.length > 0 && (
            <>
              <p className="muted small">
                {digestRef
                  ? 'This image runs by digest, so a patched tag cannot be retagged onto it; switch compose to a tag first.'
                  : local
                    ? 'Upgrade them in your image build, or build a patched copy from any terminal with:'
                    : "App libraries can't be patched in place. A newer image is the supported fix; or build a patched copy from any terminal with:"}
              </p>
              {appBuild ? (
                <>
                  <Diff wrap lines={[{ t: 'add', s: appBuild }]} copy={appBuild} />
                  <p className="muted small">
                    {appCmds.length} upgrade {appCmds.length === 1 ? 'command' : 'commands'} for {app.length}{' '}
                    {app.length === 1 ? 'library' : 'libraries'}
                    {appMajor.length > 0 && ` · major bump at minimum for ${appMajor.slice(0, 4).join(', ')}${appMajor.length > 4 ? ` +${appMajor.length - 4}` : ''}`}
                    {appNoCmd > 0 && ` · ${appNoCmd} not patchable (rebuilt binaries)`}.
                  </p>
                  {appCi && (
                    <details className="debug-box">
                      <summary className="small">CI patch workflow (recommended)</summary>
                      <pre className="small">{appCi}</pre>
                      <CopyButton text={appCi} label="Copy CI patch files" />
                    </details>
                  )}
                  {detail.apply && <UsePatched output={appRef} apply={detail.apply} />}
                  {!readOnly && image?.imageId && (
                    <ApplyPatchedButton
                      imageId={image.imageId}
                      source="app"
                      onLog={onLog}
                      label="Switch to patched copy (retag + recreate)"
                    />
                  )}
                </>
              ) : (
                <Diff
                  lines={appCmds.map((c) => ({ t: 'add', s: `RUN ${c}` }))}
                  copy={appCmds.map((c) => `RUN ${c}`).join('\n')}
                />
              )}
              <p className="muted small">
                Each command upgrades the library to the latest version (the table shows the lowest version that fixes
                the finding); a major-version bump can break the app, so test the rebuilt copy.
              </p>
              {appManagers.has('pip') && (
                <p className="muted small">Use the image's <code>pip</code> or its virtualenv path (e.g. <code>/opt/venv/bin/pip</code>) if it isn't on <code>PATH</code>.</p>
              )}
              {appManagers.has('composer') && (
                <p className="muted small"><code>composer</code> must be in the build stage; the update can conflict with the app's pinned versions, so test the rebuilt image.</p>
              )}
            </>
          )}
          {appNotes.map((n, i) => <p key={i} className="muted small">{n}</p>)}
          <p className="muted small">
            {local
              ? 'Also update its dependency file (package.json, composer.json, go.mod, requirements.txt) so future rebuilds stay fixed.'
              : "These are built into the app, so only the image's maintainers can update them: patching can't change them."}
          </p>
        </div>
      )}
    </>
  );
}

/** One image's detail (findings, packages, update and comparisons), polled while a comparison scan runs. */
export function useImageDetail(imageId, refreshKey) {
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      setDetail(await api.securityImage(imageId));
      setError('');
    } catch (e) {
      setError(e.message);
    }
  }, [imageId]);

  useEffect(() => {
    load();
    const refresh = () => { if (!document.hidden) load(); };
    const t = setInterval(refresh, 5000);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(t);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [load, refreshKey]);

  const comparing = detail?.update?.compares?.some((c) => c.status === 'queued' || c.status === 'scanning');
  const pr = detail?.patch?.result;
  const patching = pr && (['queued', 'running'].includes(pr.status)
    || (pr.status === 'done' && (!pr.scan || ['queued', 'scanning'].includes(pr.scan.status)))
    || (pr.status === 'done' && pr.autoApply && !pr.applyDone && !pr.applyError));
  const backupScanning = ['queued', 'scanning'].includes(detail?.applied?.original?.status);
  useEffect(() => {
    if (!comparing && !patching && !backupScanning) return undefined;
    const t = setInterval(load, 1500);
    return () => clearInterval(t);
  }, [comparing, patching, backupScanning, load]);

  const patch = async (apply = false) => {
    await api.securityPatch(imageId, apply);
    await load();
  };

  const compare = async (tag) => {
    try {
      await api.securityCompare(imageId, tag);
      await load();
    } catch (e) {
      setError(e.message);
    }
  };

  return { detail, error, compare, patch, reload: load };
}

/** A short label for what the registry has: "newer build", "1.29-alpine available". */
export function UpdateBadge({ u }) {
  if (!u || u.status !== 'done') return u?.status === 'checking' ? <span className="upd-badge muted">checking…</span> : null;
  if (u.inRegistry === false) return <span className="upd-badge muted" title="Not found in a public registry">built here</span>;
  if (u.newerBuild) return <span className="upd-badge on" title={`A newer build of ${u.tag} is in the registry`}>newer build</span>;
  const c = u.candidates || {};
  const next = c.patch || c.minor;
  if (next) return <span className="upd-badge on" title={`Newer version: ${next}`}>{next} available</span>;
  if (c.major) return <span className="upd-badge" title={`Newer major version: ${c.major}`}>{c.major} available</span>;
  return null;
}
