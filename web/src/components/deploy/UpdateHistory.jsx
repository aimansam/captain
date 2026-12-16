import { ago } from '../../api.js';
import { CopyButton } from '../security/Remedy.jsx';

/** Recent update/patch/deploy actions with rollback/log actions, plus the starter templates. */
export function UpdateHistory({ actions, templates, rolling, readOnly, onRollback, onLog }) {
  return (
    <>
      <section className="panel">
        <div className="panel-head">
          <h2>Recent actions</h2>
          <span className="muted small">
            last {actions.retention?.max ?? 200} / {actions.retention?.maxAgeDays ?? 90} days
          </span>
          <a className="ghost small-btn" href="/api/security/audit" target="_blank" rel="noreferrer">Export JSON</a>
          <a className="ghost small-btn" href="/api/security/audit.csv" download>Export CSV</a>
        </div>
        {!actions.items?.length ? (
          <p className="muted small">No actions recorded yet.</p>
        ) : (
          <div className="action-list">
            {actions.items.map((a) => {
              const deploy = (actions.deploys || []).find((d) => d.project === a.project);
              const canRollback = a.project && ['update', 'rebuild'].includes(a.kind) && a.status === 'done'
                && deploy?.status === 'healthy' && deploy.previous?.length > 0;
              return (
                <div key={a.id} className="action-row">
                  <span className="tag">{a.kind}</span>
                  <span className="small">
                    <b>{a.target}</b>{a.detail ? ` · ${a.detail}` : ''}
                  </span>
                  <span className={`small ${a.status === 'done' ? 'ok-text' : a.status === 'running' ? 'muted' : 'err-text'}`}>
                    {a.status}
                  </span>
                  <span className="muted small">
                    {ago(a.at)}{a.endedAt && a.endedAt > a.at ? ` · ${Math.max(1, Math.round((a.endedAt - a.at) / 1000))}s` : ''}
                  </span>
                  {a.error && <span className="err-text small" title={a.error}>{a.error}</span>}
                  {deploy?.changes?.length > 0 && ['update', 'rebuild'].includes(a.kind) && (
                    <span className="muted small">
                      {deploy.changes.map((c) => `${c.ref}: ${c.previousDigest ? String(c.previousDigest).slice(0, 12) : 'new'} → ${c.digest ? String(c.digest).slice(0, 12) : 'removed'}${c.scanDelta != null ? ` (findings ${c.scanBefore} → ${c.scanAfter})` : ''}`).join('; ')}
                    </span>
                  )}
                  {a.jobId && a.jobAvailable && (
                    <button className="link small" onClick={() => onLog({
                      project: a.project || a.target, jobId: a.jobId, title: `${a.kind}: ${a.target}`,
                    })}>
                      log
                    </button>
                  )}
                  {canRollback && (
                    <button className="ghost small-btn" disabled={!!rolling || readOnly}
                      title="Restore the image tags from before this deploy and recreate the project"
                      onClick={() => onRollback(a.project)}>
                      {rolling === a.project ? 'Rolling back…' : 'Rollback'}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="panel">
        <div className="panel-head">
          <h2>Starter templates</h2>
          <span className="muted small">safe compose defaults · localhost bindings · healthchecks</span>
        </div>
        <div className="action-list">
          {templates.map((t) => (
            <details key={t.id} className="debug-box">
              <summary className="small"><b>{t.name}</b> — {t.description}</summary>
              <pre className="small">{t.compose}</pre>
              <CopyButton text={t.compose} label={`Copy ${t.name} compose`} />
            </details>
          ))}
        </div>
      </section>
    </>
  );
}
