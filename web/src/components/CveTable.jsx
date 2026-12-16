import { useMemo, useState } from 'react';

const SEV = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'UNKNOWN'];
const KIND = {
  os: ['System', 'A system package (apk, apt or rpm): an update, a patch or a rebuilt base image fixes it'],
  app: ['App', 'An app library: only whoever builds the app can update it'],
};

export function CveTable({ detail }) {
  const [fixable, setFixable] = useState(false);
  const [min, setMin] = useState('LOW');
  const [kind, setKind] = useState('');

  const rows = useMemo(() => {
    const limit = SEV.indexOf(min);
    return detail.vulns.filter((v) => SEV.indexOf(v.severity) <= limit && (!fixable || v.fixed) && (!kind || (v.kind || 'os') === kind));
  }, [detail, fixable, min, kind]);
  const app = detail.vulns.some((v) => v.kind === 'app');

  return (
    <>
      <div className="cve-filters">
        <label className="opt inline">
          <input type="checkbox" checked={fixable} onChange={() => setFixable(!fixable)} /> Fixable only
        </label>
        <label className="inline">
          Minimum severity{' '}
          <select value={min} onChange={(e) => setMin(e.target.value)}>
            {['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].map((s) => <option key={s} value={s}>{s.toLowerCase()}</option>)}
          </select>
        </label>
        {app && (
          <label className="inline">
            Kind{' '}
            <select value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="">all</option>
              <option value="os">system packages</option>
              <option value="app">app libraries</option>
            </select>
          </label>
        )}
        <span className="muted small">
          {rows.length} shown{detail.total > detail.vulns.length && ` (the ${detail.vulns.length} most severe of ${detail.total} are stored)`}
        </span>
      </div>
      <div className="tbl-wrap">
        <table className="tbl">
          <thead><tr><th>CVE</th><th>Severity</th><th>Package</th><th>Kind</th><th>Installed</th><th>Fixed in</th><th>Summary</th></tr></thead>
          <tbody>
            {rows.slice(0, 200).map((v) => (
              <tr key={`${v.id}-${v.pkg}-${v.installed}`}>
                <td><a href={`https://avd.aquasec.com/nvd/${v.id.toLowerCase()}`} target="_blank" rel="noreferrer noopener">{v.id}</a></td>
                <td><span className={`sev ${v.severity === 'CRITICAL' ? 'high' : v.severity.toLowerCase()}`}>{v.severity.toLowerCase()}</span></td>
                <td title={v.target || undefined}>{v.pkg}</td>
                <td><span className={`kind ${v.kind || 'os'}`} title={`${KIND[v.kind || 'os'][1]}${v.type ? ` (${v.type})` : ''}`}>{KIND[v.kind || 'os'][0]}</span></td>
                <td className="num">{v.installed}</td>
                <td className="num">{v.fixed || <span className="muted">no fix yet</span>}</td>
                <td className="muted">{v.title}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length > 200 && <p className="muted small">Showing the first 200 rows. Narrow the filters to see others.</p>}
    </>
  );
}
