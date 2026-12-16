import { External, Lock } from '../layout/Icons.jsx';
import { hostLabel, portTitle, portUrl } from '../../ports.js';

// One open (published) port: the host port, what you type in the browser. Its internal side is in the
// Internal group and the tooltip.
export default function PortChip({ p, running = true }) {
  const url = running ? portUrl(p) : null;
  const body = (
    <>
      {p.bind === 'local' && <Lock />}
      <b>{hostLabel(p)}</b>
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
