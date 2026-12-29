import { href } from '../../router.js';
import CopyButton from '../layout/CopyButton.jsx';

/** Compose files with safe defaults to start a project from, or to copy where creating is off. */
export default function StarterTemplates({ templates, canCreate }) {
  if (!templates.length) return null;
  return (
    <section className="panel">
      <div className="panel-head">
        <h2>Starter templates</h2>
        <span className="muted small">safe defaults: localhost ports, healthchecks, named volumes</span>
      </div>
      <ul className="tpl-list">
        {templates.map((t) => (
          <li key={t.id}>
            <details className="debug-box">
              <summary><b>{t.name}</b> <span className="small">{t.description}</span></summary>
              <pre className="small">{t.compose}</pre>
              <CopyButton text={t.compose} label={`Copy ${t.name} compose`} />
            </details>
            {canCreate && <a className="btn-link ghost small-btn" href={href('compose', 'new', t.id)} aria-label={`New project from ${t.name}`}>Use</a>}
          </li>
        ))}
      </ul>
    </section>
  );
}
