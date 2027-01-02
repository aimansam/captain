import { ago } from '../../api.js';
import { groupByDay } from '../../days.js';
import { actionLabel } from '../../system.js';
import Section from '../layout/Section.jsx';

const short = (digest, none) => (digest ? String(digest).replace(/^sha256:/, '').slice(0, 12) : none);
const seconds = (a) => (a.endedAt && a.endedAt > a.at ? `${Math.max(1, Math.round((a.endedAt - a.at) / 1000))} s` : '');

/** One action: what it was done to and what it did; then when, how long and by whom. */
export function Action({ a, deploy = null, rolling, readOnly, onRollback, onLog }) {
  const deploys = ['update', 'rebuild'].includes(a.kind);
  const canRollback = a.project && deploys && a.status === 'done' && deploy?.status === 'healthy' && deploy.previous?.length > 0;
  const busy = ['running', 'queued'].includes(a.status);
  return (
    <li className="act">
      <div className="act-what">
        <b>{a.target}</b>
        <span>{actionLabel(a.kind)}{a.detail ? ` · ${a.detail}` : ''}</span>
        {a.error && <span className="bad-text">{a.error}</span>}
        {deploys && deploy?.changes?.length > 0 && (
          <span>
            {deploy.changes.map((c) => `${c.ref}: ${short(c.previousDigest, 'new')} → ${short(c.digest, 'removed')}${c.scanDelta != null ? ` (findings ${c.scanBefore} → ${c.scanAfter})` : ''}`).join('; ')}
          </span>
        )}
      </div>
      {a.status !== 'done' && (
        <span className={`act-state ${busy ? '' : 'bad-text'}`}>{a.status === 'running' && <span className="spinner" aria-hidden="true" />}<span>{a.status}</span></span>
      )}
      <span className="act-when">{[ago(a.at), seconds(a), a.by && `by ${a.by}`].filter(Boolean).join(' · ')}</span>
      <span className="act-do">
        {a.jobId && a.jobAvailable && (
          <button className="btn btn-sm" onClick={() => onLog({ project: a.project || a.target, jobId: a.jobId, title: `${actionLabel(a.kind)}: ${a.target}` })}>Log</button>
        )}
        {canRollback && (
          <button className="btn btn-sm" disabled={!!rolling || readOnly}
            title="Restore the image tags from before this deploy and recreate the project"
            onClick={() => onRollback(a.project)}>
            {rolling === a.project ? 'Rolling back…' : 'Roll back'}
          </button>
        )}
      </span>
    </li>
  );
}

/**
 * Recent actions (updates, rebuilds, patches, compose edits, cleanup) by day, with their log and
 * rollback. `items` is the filtered list to show (all of `actions.items` by default); `toolbar`
 * sits under the heading.
 */
export function RecentActions({ title = 'Recent actions', actions, items: shown, toolbar, loading, error, onRetry, rolling, readOnly, onRollback, onLog }) {
  const all = actions?.items || [];
  const items = shown || all;
  return (
    <Section title={title}
      hint={`The latest ${all.length}. Captain keeps ${actions?.retention?.max ?? 200} for up to ${actions?.retention?.maxAgeDays ?? 90} days, and an export has them all.`}
      actions={<>
        {loading && all.length > 0 && <span className="muted small" role="status"><span className="spinner" aria-hidden="true" /> Refreshing…</span>}
        <a className="btn btn-sm" href="/api/security/audit" target="_blank" rel="noreferrer">Export JSON</a>
        <a className="btn btn-sm" href="/api/security/audit.csv" download>Export CSV</a>
      </>}>
      {toolbar}
      {error && (
        <p className="banner">
          Couldn’t load recent actions: {error}.{' '}
          {onRetry && <button className="link small" disabled={loading} onClick={onRetry}>Retry</button>}
        </p>
      )}
      {loading && !items.length ? (
        <p className="muted" role="status"><span className="spinner" aria-hidden="true" /> Loading actions…</p>
      ) : !items.length ? (
        error ? null : <p className="muted">{all.length ? 'No actions match.' : 'No actions recorded yet.'}</p>
      ) : groupByDay(items, (a) => a.at).map((g) => (
        <div key={g.key} className="day-group">
          <h3 className="day-head">{g.label}</h3>
          <ul className="acts">
            {g.items.map((a) => (
              <Action key={a.id} a={a} deploy={(actions.deploys || []).find((d) => d.project === a.project)}
                rolling={rolling} readOnly={readOnly} onRollback={onRollback} onLog={onLog} />
            ))}
          </ul>
        </div>
      ))}
    </Section>
  );
}
