import { ago } from '../../api.js';
import { CopyButton } from '../security/Remedy.jsx';

/** Recent update/patch/deploy actions with rollback/log actions. */
export function RecentActions({ actions, loading, error, onRetry, rolling, readOnly, onRollback, onLog }) {
  const items = actions?.items || [];
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Recent actions</h2>
        <span className="muted small">
          last {actions?.retention?.max ?? 200} / {actions?.retention?.maxAgeDays ?? 90} days
          {loading && <span className="status-line"> <span className="spinner" />refreshing…</span>}
        </span>
        <a className="ghost small-btn" href="/api/security/audit" target="_blank" rel="noreferrer">Export JSON</a>
        <a className="ghost small-btn" href="/api/security/audit.csv" download>Export CSV</a>
      </div>
      {error && (
        <p className="banner">
          Couldn't load recent actions: {error}.{' '}
          {onRetry && <button className="link small" disabled={loading} onClick={onRetry}>Retry</button>}
        </p>
      )}
      {loading && !items.length ? (
        <p className="status-line small"><span className="spinner" />Loading actions…</p>
      ) : !items.length ? (
        error ? null : <p className="muted small">No actions recorded yet.</p>
      ) : (
        <div className="action-list">
          {items.map((a) => {
            const deploy = (actions.deploys || []).find((d) => d.project === a.project);
            const canRollback = a.project && ['update', 'rebuild'].includes(a.kind) && a.status === 'done'
              && deploy?.status === 'healthy' && deploy.previous?.length > 0;
            return (
              <div key={a.id} className="action-row">
                <span className="tag">{a.kind}</span>
                <span className="small">
                  <b>{a.target}</b>{a.detail ? ` · ${a.detail}` : ''}
                </span>
                <span className={`small ${a.status === 'done' ? 'ok-text' : ['running', 'queued'].includes(a.status) ? 'muted' : 'err-text'}`}>
                  {a.status === 'running' && <span className="spinner" />}{a.status}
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
  );
}

/** Safe starter compose templates. */
export function StarterTemplates({ templates }) {
  if (!templates?.length) return null;
  return (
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
  );
}
