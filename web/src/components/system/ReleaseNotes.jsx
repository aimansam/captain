import { ago } from '../../api.js';
import { inlineParts, noteBlocks } from '../../releaseNotes.js';

function Inline({ parts }) {
  return parts.map((p, i) => {
    if (p.type === 'bold') return <b key={i}><Inline parts={p.parts} /></b>;
    if (p.type === 'code') return <code key={i}>{p.text}</code>;
    if (p.type === 'link') return <a key={i} href={p.href} target="_blank" rel="noreferrer">{p.text}</a>;
    return p.text;
  });
}

const Line = ({ text }) => <Inline parts={inlineParts(text)} />;

function Notes({ text }) {
  const blocks = noteBlocks(text);
  if (!blocks.length) return <p className="muted">This release has no notes.</p>;
  return blocks.map((b, i) => {
    if (b.type === 'list') return <ul key={i}>{b.items.map((t, j) => <li key={j}><Line text={t} /></li>)}</ul>;
    return <p key={i}>{b.type === 'head' ? <b><Line text={b.text} /></b> : <Line text={b.text} />}</p>;
  });
}

/** What each release changes, newest first and open; older ones that come with it are folded. */
export default function ReleaseNotes({ notes, label = 'Release notes' }) {
  return (
    <div className="rel-notes small" tabIndex={0} role="region" aria-label={label}>
      {notes.map((n, i) => (
        <details key={n.version} open={i === 0}>
          <summary><b>{n.version}</b>{n.at && <span className="muted"> · {ago(n.at)}</span>}</summary>
          <Notes text={n.text} />
        </details>
      ))}
    </div>
  );
}
