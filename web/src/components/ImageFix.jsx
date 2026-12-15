import { useCallback, useEffect, useState } from 'react';
import { ago, api } from '../api.js';
import { CopyButton } from './Remedy.jsx';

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
  const levelOf = (tag) => Object.entries(u.candidates || {}).find(([, t]) => t === tag)?.[0];
  return (
    <>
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

export function Packages({ detail }) {
  const [all, setAll] = useState(false);
  const pk = detail.packages || [];
  const fixes = pk.reduce((n, p) => n + p.count, 0);
  const shown = all ? pk : pk.slice(0, 6);
  const os = detail.os;
  const local = detail.update?.inRegistry === false;
  const cmd = os && UPGRADE_CMD[os.family];
  return (
    <div className="fixp-sec">
      <h3>
        Packages to upgrade
        {pk.length > 0 && <span className="muted small"> {pk.length} {pk.length === 1 ? 'package fixes' : 'packages fix'} {fixes} {fixes === 1 ? 'finding' : 'findings'}</span>}
      </h3>
      {os && (
        <p className="small">
          <span className="muted">Base system: </span>{os.family} {os.name}
          {os.eosl && <span className="bad-text"> · end of life: it gets no more security fixes, so move to a newer base image</span>}
        </p>
      )}
      {pk.length === 0 ? (
        <p className="muted small">None of the findings has a fixed version yet.</p>
      ) : (
        <>
          <table className="tbl pk">
            <thead><tr><th>Package</th><th>Installed</th><th>Upgrade to</th><th>Fixes</th></tr></thead>
            <tbody>
              {shown.map((p) => (
                <tr key={p.pkg}>
                  <td>{p.pkg}</td>
                  <td className="num">{p.installed}</td>
                  <td className="num">{p.fixedIn}</td>
                  <td><SevDot severity={p.worst} /> <span className="muted small">{p.count} {p.count === 1 ? 'finding' : 'findings'}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
          {pk.length > 6 && <button className="link small" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${pk.length}`}</button>}
          {local && cmd && (
            <p className="small">
              <span className="muted">For an image you build, upgrade its system packages in the Dockerfile and rebuild: </span>
              <code>{cmd}</code> <CopyButton text={cmd} />
            </p>
          )}
          {!local && <p className="muted small">For a published image, a newer build or version (see Update) is usually the way to get these.</p>}
        </>
      )}
    </div>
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

  useEffect(() => { load(); }, [load, refreshKey]);

  const comparing = detail?.update?.compares?.some((c) => c.status === 'queued' || c.status === 'scanning');
  useEffect(() => {
    if (!comparing) return undefined;
    const t = setInterval(load, 1500);
    return () => clearInterval(t);
  }, [comparing, load]);

  const compare = async (tag) => {
    try {
      await api.securityCompare(imageId, tag);
      await load();
    } catch (e) {
      setError(e.message);
    }
  };

  return { detail, error, compare };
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
