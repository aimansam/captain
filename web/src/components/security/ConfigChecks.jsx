import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { go, href } from '../../router.js';
import Drawer from '../layout/Drawer.jsx';
import FilterChips from '../layout/FilterChips.jsx';
import { Chevron } from '../layout/Icons.jsx';
import { FixBlock, Text } from './Remedy.jsx';

export const SEVERITY_LABEL = { high: 'High', medium: 'Medium', low: 'Low' };

// "5432, 80 accepted": what is open, then what the label already accepts.
const detailOf = (c) => [c.detail, !c.ignored && c.accepted?.length > 0 && `${c.accepted.join(', ')} accepted`].filter(Boolean).join(' · ');

function CheckRow({ check, items, open, onToggle }) {
  const ref = useRef(null);
  // Opened from a link (Fix first, a risk badge): bring it into view once.
  const linked = useRef(open);
  useEffect(() => { if (linked.current) ref.current?.scrollIntoView({ block: 'center' }); }, []);
  const openCount = items.filter((c) => !c.ignored).length;

  return (
    <div className="check" ref={ref}>
      <button className="check-head" aria-expanded={open} onClick={onToggle}>
        <Chevron open={open} />
        <span className={`sev ${check.severity}`}>{SEVERITY_LABEL[check.severity]}</span>
        <b>{check.title}</b>
        <span className="muted small">
          {openCount} {openCount === 1 ? 'container' : 'containers'}
          {items.length > openCount && `, ${items.length - openCount} accepted`}
        </span>
      </button>
      {open && (
        <div className="check-body">
          <p className="muted small"><Text>{check.why}</Text></p>
          <ul className="check-items">
            {items.map((c) => (
              <li key={c.id}>
                <span className={`chip ${c.ignored ? 'accepted' : ''}`} title={c.ignored ? 'Accepted via captain.security.ignore' : undefined}>
                  {c.name}{detailOf(c) && <span className="muted"> · {detailOf(c)}</span>}{c.ignored && ' · accepted'}
                </span>
                <a className="btn-link ghost small-btn" href={href('security', 'config', check.check, c.name)}>
                  {c.ignored ? 'Details' : 'Fix'}
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** One container's fix for one check, beside the list. */
function FixDrawer({ check, item, onClose }) {
  return (
    <Drawer
      title={check.title}
      subtitle={item.name}
      head={<span className={`sev ${check.severity}`}>{SEVERITY_LABEL[check.severity]}</span>}
      onClose={onClose}
    >
      <dl className="facts">
        <dt>Container</dt>
        <dd>
          <a href={href('containers', item.name)}>{item.name}</a>
          {detailOf(item) && <span className="muted"> · {detailOf(item)}</span>}
          {item.ignored && <span className="tag">accepted</span>}
          {item.stopped && <span className="tag">stopped</span>}
        </dd>
      </dl>
      <h3 className="sd-h">Why it matters</h3>
      <p className="small"><Text>{check.why}</Text></p>
      <h3 className="sd-h">How to fix</h3>
      <p className="small"><Text>{check.fix}</Text></p>
      <FixBlock id={item.id} check={check.check} />
    </Drawer>
  );
}

export default function ConfigChecks({ filter, onFilter, check: linkedCheck, container }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [sev, setSev] = useState('all');
  const [open, setOpen] = useState(() => new Set(linkedCheck ? [linkedCheck] : []));
  const [showStopped, setShowStopped] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await api.securityChecks());
      setError('');
    } catch (e) {
      setError(e.message);
    }
  }, []);

  useEffect(() => { load(); }, [load]);
  // A link to another check opens it too, without closing the ones already open.
  useEffect(() => { if (linkedCheck) setOpen((s) => (s.has(linkedCheck) ? s : new Set(s).add(linkedCheck))); }, [linkedCheck]);

  if (error) return <p className="banner">{error}</p>;
  if (!data) return <p className="muted">Checking your containers…</p>;

  const accepted = data.checks.reduce((n, c) => n + c.containers.filter((x) => x.ignored && !x.stopped).length, 0);
  const d = data.daemon;
  const q = filter.trim().toLowerCase();
  const rowsOf = (stopped) => data.checks
    .filter((c) => sev === 'all' || sev === 'accepted' || c.severity === sev)
    .map((c) => ({
      check: c,
      items: c.containers.filter((x) => Boolean(x.stopped) === stopped && (!q || x.name.toLowerCase().includes(q)) && (sev !== 'accepted' || x.ignored)),
    }))
    .filter((r) => r.items.length);
  const rows = rowsOf(false);
  const stoppedRows = rowsOf(true);
  const stoppedCount = new Set(stoppedRows.flatMap((r) => r.items.map((x) => x.id))).size;
  const toggle = (k) => setOpen((s) => {
    const n = new Set(s);
    if (n.has(k)) n.delete(k); else n.add(k);
    return n;
  });
  const drawerCheck = container && data.checks.find((c) => c.check === linkedCheck);
  const drawerItem = drawerCheck?.containers.find((x) => x.name === container);
  // Looking for a container by name, or following a link to one, finds it when it is stopped too.
  const stoppedOpen = showStopped || Boolean(q) || Boolean(drawerItem?.stopped);

  return (
    <>
      <section className="panel daemon-line">
        <h2>Docker daemon</h2>
        <span className="muted small">{d.version}</span>
        <span className={`chip ${d.seccomp ? 'good' : 'bad'}`}>seccomp {d.seccomp ? 'on' : 'off'}</span>
        <span className={`chip ${d.apparmor ? 'good' : ''}`}>AppArmor {d.apparmor ? 'on' : 'off'}</span>
        <span className={`chip ${d.rootless ? 'good' : ''}`}>{d.rootless ? 'rootless' : 'runs as root'}</span>
        <span className="chip">{d.storageDriver}</span>
        {d.cgroup && <span className="chip">cgroup {d.cgroup}</span>}
      </section>
      {d.findings.map((f) => (
        <p key={f.title} className="banner">{f.title}. <Text>{f.fix}</Text></p>
      ))}

      <section className="panel">
        <div className="panel-head">
          <FilterChips
            label="Severity"
            value={sev}
            onChange={setSev}
            items={[
              ['all', 'All'],
              ['high', 'High', data.summary.high, 'bad'],
              ['medium', 'Medium', data.summary.medium, 'warn'],
              ['low', 'Low', data.summary.low],
              ['accepted', 'Accepted', accepted],
            ]}
          />
          <input className="mini-search" placeholder="Filter by container" aria-label="Filter by container" value={filter} onChange={(e) => onFilter(e.target.value)} />
          <button className="ghost" onClick={load}>Re-check</button>
        </div>
        {data.checks.length === 0 && <p className="empty">No findings. Nice.</p>}
        {data.checks.length > 0 && rows.length === 0 && (
          <p className="empty">{stoppedRows.length > 0 ? 'Nothing on running containers.' : 'Nothing matches.'}</p>
        )}
        {rows.map(({ check, items }) => (
          <CheckRow key={check.check} check={check} items={items} open={open.has(check.check)} onToggle={() => toggle(check.check)} />
        ))}
      </section>

      {stoppedRows.length > 0 && (
        <section className="panel stopped-checks">
          <button className="check-head" aria-expanded={stoppedOpen} onClick={() => setShowStopped(!stoppedOpen)} disabled={Boolean(q)}>
            <Chevron open={stoppedOpen} />
            <b>Stopped containers</b>
            <span className="muted small">
              {stoppedCount} {stoppedCount === 1 ? 'container' : 'containers'} with findings. They don’t count in the score until they run.
            </span>
          </button>
          {stoppedOpen && stoppedRows.map(({ check, items }) => (
            <CheckRow
              key={check.check} check={check} items={items}
              open={open.has(`stopped:${check.check}`) || (Boolean(drawerItem?.stopped) && check.check === linkedCheck)}
              onToggle={() => toggle(`stopped:${check.check}`)}
            />
          ))}
        </section>
      )}

      {container && (drawerItem
        ? <FixDrawer check={drawerCheck} item={drawerItem} onClose={() => go('security', 'config', linkedCheck)} />
        : (
          <Drawer title={container} onClose={() => go('security', 'config')}>
            <p className="muted">This check no longer finds anything on {container}.</p>
          </Drawer>
        ))}
    </>
  );
}
