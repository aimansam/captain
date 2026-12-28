import { useState } from 'react';
import { appPatchedRef } from '../../patchedRef.js';
import { SevDot } from './ImageBits.jsx';
import { ApplyPatchedButton, PatchBox, UsePatched } from './PatchBox.jsx';
import CopyButton from '../layout/CopyButton.jsx';
import { Diff } from './Remedy.jsx';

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

const majorOf = (v = '') => {
  const m = String(v).replace(/^\d+:/, '').match(/^[^\d]*(\d+)/);
  return m ? m[1] : '';
};
const isMajorBump = (p) => majorOf(p.installed) && majorOf(p.fixedIn) && majorOf(p.installed) !== majorOf(p.fixedIn);
const count = (list) => list.reduce((n, p) => n + p.count, 0);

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
                    : "A newer image is the supported fix; or build a patched copy with Patch above, or from any terminal with:"}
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
