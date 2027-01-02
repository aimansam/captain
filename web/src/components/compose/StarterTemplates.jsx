import { useState } from 'react';
import { href } from '../../router.js';
import CopyButton from '../layout/CopyButton.jsx';
import Section from '../layout/Section.jsx';

/** Compose files with safe defaults to start a project from, or to copy where creating is off. */
export default function StarterTemplates({ templates, canCreate }) {
  const [shown, setShown] = useState(null);
  if (!templates.length) return null;
  return (
    <Section title="Starter templates" hint="Safe defaults: localhost ports, healthchecks, named volumes.">
      <ul className="todo tpl-list">
        {templates.map((t) => (
          <li key={t.id}>
            <span className="todo-what"><b>{t.name}</b><span>{t.description}</span></span>
            <button className="btn btn-sm" aria-expanded={shown === t.id} aria-label={`${shown === t.id ? 'Hide' : 'View'} the file of ${t.name}`}
              onClick={() => setShown(shown === t.id ? null : t.id)}>{shown === t.id ? 'Hide' : 'View'}</button>
            {canCreate && <a className="btn btn-sm" href={href('compose', 'new', t.id)} aria-label={`Use ${t.name} for a new project`}>Use</a>}
            {shown === t.id && (
              <div className="tpl-file">
                <pre>{t.compose}</pre>
                <CopyButton text={t.compose} label={`Copy ${t.name} compose`} />
              </div>
            )}
          </li>
        ))}
      </ul>
    </Section>
  );
}
