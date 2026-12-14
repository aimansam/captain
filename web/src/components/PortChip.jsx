import { External, Lock } from './Icons.jsx';
import { hostLabel, insideLabel, portTitle, portUrl, sameInside } from '../ports.js';

// One published port: the host port (what you type in the browser) is prominent, the container side muted.
export default function PortChip({ p, running = true }) {
  const url = running ? portUrl(p) : null;
  const body = (
    <>
      {p.bind === 'local' && <Lock />}
      <b>{hostLabel(p)}</b>
      {!sameInside(p) && <span className="inside">→ {insideLabel(p)}</span>}
      {p.proto !== 'tcp' && <span className="proto">{p.proto}</span>}
      {p.bind !== 'all' && p.bind !== 'local' && <span className="proto">{p.bind}</span>}
      {url && <External />}
    </>
  );
  const cls = `port${running ? '' : ' idle'}${p.bind === 'local' ? ' local' : ''}`;
  return url
    ? <a className={cls} href={url} target="_blank" rel="noreferrer" title={`${portTitle(p)} Click to open.`}>{body}</a>
    : <span className={cls} title={portTitle(p, running)}>{body}</span>;
}
