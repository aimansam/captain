import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';

const TAIL = 200;

/** A container's last lines of output, scrolled to the end, in the container drawer. */
export default function LogView({ container }) {
  const [text, setText] = useState('Loading…');
  const ref = useRef(null);

  const load = useCallback(async () => {
    try {
      setText((await api.logs(container.id, TAIL)) || '(no logs)');
    } catch (e) {
      setText(`Failed to load logs: ${e.message}`);
    }
  }, [container.id]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [text]);

  return (
    <div className="log-view">
      <div className="log-bar">
        <span className="muted small">Last {TAIL} lines</span>
        <button className="ghost small-btn" onClick={load}>Refresh</button>
      </div>
      <pre ref={ref} className="log-text" tabIndex={0} aria-label={`Logs for ${container.name}`}>{text}</pre>
    </div>
  );
}
