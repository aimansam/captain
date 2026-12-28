import { useCallback, useEffect, useState } from 'react';
import { ago, api } from '../../api.js';
import { usePolling } from '../../hooks/usePolling.js';
import { SevDot } from './ImageBits.jsx';
import CopyButton from '../layout/CopyButton.jsx';
import { composeHref } from '../../router.js';
import { useAccess } from '../../hooks/useAccess.js';

// Re-exported so existing imports from './ImageFix.jsx' keep working after the split.
export { Packages } from './Packages.jsx';
export { RevertButton } from './PatchBox.jsx';

const SEV_SHORT = ['critical', 'high', 'medium', 'low'];
const LEVEL = { patch: 'patch release', minor: 'minor version', major: 'major version', latest: 'latest tag (newest release)' };

// "4 critical, 3 high" from a tally, worst first, at most two parts.
const worst = (t) => SEV_SHORT.filter((k) => t[k]).slice(0, 2).map((k) => `${t[k]} ${k}`).join(', ');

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
  const { scan } = useAccess();
  if (c.status === 'never' && !scan) return <span className="muted small">Not compared yet</span>;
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

// Advisory commands for applying an update through CI/CD or compose (Captain doesn't update images).
function UpdateHint({ apply, refName }) {
  return (
    <div className="apply">
      {apply.projects.map((p) => (
        <div key={p.project}>
          {p.self ? (
            <span className="muted small">Captain itself: re-run the install script, or <code>docker compose pull</code> where you started it.</span>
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
          <code>docker pull {refName}</code> <CopyButton text={`docker pull ${refName}`} />, then{' '}
          <span className="muted">recreate {apply.standalone.join(', ')} with the same options.</span>
        </div>
      )}
    </div>
  );
}

export function UpdateSection({ image, detail, available, onCheck, onCompare }) {
  const { scan, admin } = useAccess();
  const u = detail.update;
  if (!image.ref) {
    return <p className="muted small">This image has no tag, so there's nothing to look up. Rebuild it from an updated base image.</p>;
  }
  if (!scan && (!u || u.status === 'never')) return <p className="muted small">Not checked for updates yet.</p>;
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
    return <p className="small"><span className="err-text wrap">Couldn't check: {u.error}</span> {scan && <button className="link small" onClick={onCheck}>Try again</button>}</p>;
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
          <UpdateHint apply={detail.apply} refName={u.ref} />
        </div>
      )}
      {compares.length === 0 && !u.pulledNotRunning && (
        <p className="small">
          <span className="ok-text">Up to date.</span>
          <span className="muted"> <code>{u.ref}</code> is the newest build{u.tagsError ? '' : ', and no newer version of this tag line was found'}. Checked {ago(u.checkedAt)}. </span>
          {scan && <button className="link small" onClick={onCheck}>Check again</button>}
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
                <UpdateHint apply={detail.apply} refName={u.ref} />
              ) : detail.apply.projects.length ? (
                <>
                  <span className="small"><code>{line}</code> <CopyButton text={line} /></span>
                  <span className="small compose-links">
                    {admin && detail.apply.projects.filter((p) => !p.self).map((p) => (
                      <a key={p.project} className="btn-link ghost small-btn" href={composeHref(p.project, { image: { from: u.ref, to: `${u.name}:${c.tag}` } })}>
                        Edit in {p.project}’s compose
                      </a>
                    ))}
                  </span>
                  <span className="muted small">
                    Change the image line in your compose file and apply it through your CI/CD pipeline (or recreate the project).
                    {level === 'major' && ' Major version: read its release notes first (databases usually need a data migration).'}
                    {level === 'latest' && ' The latest tag can include a major version; read its release notes first.'}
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

  usePolling(load, 5000, refreshKey);

  const comparing = detail?.update?.compares?.some((c) => c.status === 'queued' || c.status === 'scanning');
  const pr = detail?.patch?.result;
  const patching = pr && (['queued', 'running'].includes(pr.status)
    || (pr.status === 'done' && (!pr.scan || ['queued', 'scanning'].includes(pr.scan.status)))
    || (pr.status === 'done' && pr.autoApply && !pr.applyDone && !pr.applyError)
    || (pr.status === 'done' && pr.appPatch?.status === 'running'));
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
