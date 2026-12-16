/** Compose projects with their update policy, patch state, deploy state, and promotion actions. */
export function DeployCatalog({ catalog, rolling, readOnly, onPromote }) {
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Deploy catalog</h2>
        <span className="muted small">
          {catalog.projects.length} compose {catalog.projects.length === 1 ? 'project' : 'projects'}
          {catalog.policies.maintenanceWindow ? ` · window ${catalog.policies.maintenanceWindow} UTC` : ''}
          {catalog.policies.rolloutOneByOne ? ' · one service at a time' : ''}
        </span>
      </div>
      {!catalog.projects.length ? (
        <p className="muted small">No compose projects found.</p>
      ) : (
        <div className="action-list">
          {catalog.projects.map((p) => (
            <div key={p.project} className="action-row">
              <b>{p.project}</b>
              <span className="muted small">{p.images.join(', ')}</span>
              {p.environment && <span className="tag">{p.environment}</span>}
              <span className={`tag ${p.auto ? 'ok' : ''}`}>{p.auto ? 'auto-update' : 'manual'}</span>
              {p.patched && <span className="tag">patched</span>}
              {p.rolling && <span className="tag">one-by-one</span>}
              {p.deploy?.status && <span className={`small ${p.deploy.status === 'healthy' ? 'ok-text' : p.deploy.status === 'rolled-back' ? 'err-text' : 'muted'}`}>deploy: {p.deploy.status}</span>}
              <span className="muted small">
                {p.services.map((s) => `${s.service || s.container}: ${s.ref || s.imageId.slice(7, 19)}`).join(' · ')}
              </span>
              {p.environment === 'staging' && p.deploy?.status === 'healthy' && catalog.projects
                .filter((t) => t.environment && t.environment !== p.environment)
                .map((t) => (
                  <button key={t.project} className="ghost small-btn" disabled={!!rolling || readOnly}
                    title={`Promote ${p.project} to ${t.project} using the normal update/health/rollback pipeline`}
                    onClick={() => onPromote(p.project, t.project)}>
                    {rolling === `${p.project}->${t.project}` ? 'Promoting…' : `Promote → ${t.project}`}
                  </button>
                ))}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
