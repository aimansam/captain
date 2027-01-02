import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { go, href } from '../../router.js';
import Drawer from '../layout/Drawer.jsx';
import FilterChips from '../layout/FilterChips.jsx';
import { Chevron } from '../layout/Icons.jsx';
import { FixBlock, Text } from './Remedy.jsx';

export const SEVERITY_LABEL = { high: 'High', medium: 'Medium', low: 'Low' };
const GROUPS = [
  ['high', 'High', 'Could let someone take over the host or your data. Fix these first.'],
  ['medium', 'Medium', 'More open than it needs to be.'],
  ['low', 'Low', 'Good practice: limits the damage when something else goes wrong.'],
  ['accepted', 'Accepted', 'Nothing left open: the ignore label accepts these on every container listed.'],
];

// "5432, 80 accepted": what is open, then what the label already accepts.
const detailOf = (c) => [c.detail, !c.ignored && c.accepted?.length > 0 && `${c.accepted.join(', ')} accepted`].filter(Boolean).join(' · ');

function CheckRow({ check, items, open, onToggle }) {
  const ref = useRef(null);
  // Opened from a link (Fix first, a risk badge): bring it into view once.
  const linked = useRef(open);
  useEffect(() => { if (linked.current) ref.current?.scrollIntoView({ block: 'center' }); }, []);
  const openCount = items.filter((c) => !c.ignored).length;
  const names = items.map((c) => c.name);

  return (
    <div className="check" ref={ref}>
      <button className="check-head" aria-expanded={open} onClick={onToggle}>
        <Chevron open={open} />
        <b>{check.title}</b>
        <span className="check-on">
          {names.length > 2
            ? `${openCount || names.length} containers${openCount && names.length > openCount ? `, ${names.length - openCount} accepted` : ''}`
            : names.join(', ')}
        </span>
      </button>
      {open && (
        <div className="check-body">
          <p className="muted"><Text>{check.why}</Text></p>
          <ul className="check-items">
            {items.map((c) => (
              <li key={c.id}>
                <span className="min-w-0 flex-1 wrap-anywhere" title={c.ignored ? 'Accepted via captain.security.ignore' : undefined}>
                  <b>{c.name}</b>{detailOf(c) && <span className="muted"> {detailOf(c)}</span>}{c.ignored && <span className="tag">accepted</span>}
                </span>
                <a className="btn btn-sm" href={href('security', 'config', check.check, c.name)}>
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
  const groupOf = (r) => (r.items.every((x) => x.ignored) ? 'accepted' : r.check.severity);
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
      {d.findings.map((f) => (
        <p key={f.title} className="banner">{f.title}. <Text>{f.fix}</Text></p>
      ))}

      <section className="panel sec">
        <div className="sec-head">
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
          <div className="sec-actions">
            <input className="w-50" placeholder="Filter by container" aria-label="Filter by container" value={filter} onChange={(e) => onFilter(e.target.value)} />
            <button className="btn" onClick={load}>Re-check</button>
          </div>
        </div>
        {data.checks.length === 0 && <p className="empty">No findings. Nice.</p>}
        {data.checks.length > 0 && rows.length === 0 && (
          <p className="empty">{stoppedRows.length > 0 ? 'Nothing on running containers.' : 'Nothing matches.'}</p>
        )}
        {GROUPS.map(([g, title, hint]) => {
          const list = rows.filter((r) => groupOf(r) === g);
          if (!list.length) return null;
          return (
            <div key={g} className="check-group">
              <div className="group-head"><h2 className={`sev-h ${g}`}>{title}</h2><p>{hint}</p></div>
              {list.map(({ check, items }) => (
                <CheckRow key={check.check} check={check} items={items} open={open.has(check.check)} onToggle={() => toggle(check.check)} />
              ))}
            </div>
          );
        })}
      </section>

      {stoppedRows.length > 0 && (
        <section className="panel sec stopped-checks">
          <button className="check-head" aria-expanded={stoppedOpen} onClick={() => setShowStopped(!stoppedOpen)} disabled={Boolean(q)}>
            <Chevron open={stoppedOpen} />
            <b>Stopped containers</b>
            <span className="check-on">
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

      <section className="panel sec daemon">
        <h2>Docker daemon</h2>
        <dl>
          {[
            ['Version', d.version],
            ['Seccomp', d.seccomp ? 'on' : 'off', d.seccomp ? 'ok-text' : 'bad-text'],
            ['AppArmor', d.apparmor ? 'on' : 'off', d.apparmor ? 'ok-text' : ''],
            ['Runs as', d.rootless ? 'rootless' : 'root', d.rootless ? 'ok-text' : ''],
            ['Storage', d.storageDriver],
            d.cgroup && ['Cgroup', d.cgroup],
          ].filter(Boolean).map(([k, v, tone]) => <div key={k}><dt>{k}</dt><dd className={tone}>{v}</dd></div>)}
        </dl>
      </section>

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
