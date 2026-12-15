import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import Changes from './Changes.jsx';
import ConfigChecks from './ConfigChecks.jsx';
import Updates from './Updates.jsx';
import Vulnerabilities from './Vulnerabilities.jsx';

const TABS = [
  ['config', 'Config checks'],
  ['vulns', 'Vulnerabilities'],
  ['updates', 'Updates'],
  ['changes', 'Changes'],
];

// Small counts on the Updates and Changes tabs, so there is a reason to look.
async function tabCounts() {
  const [checks, images] = await Promise.all([api.securityChecks(), api.securityImages()]);
  const updates = images.filter((i) => {
    const u = i.update;
    return u?.status === 'done' && (u.newerBuild || u.candidates?.patch || u.candidates?.minor);
  }).length;
  const review = checks.changes ? checks.changes.added.length + checks.changes.fixed.length : 0;
  const scans = images.filter((i) => i.changes && (i.changes.fixed.total || i.changes.added.total)).length;
  return { updates, changes: review + scans };
}

export default function SecurityView({ demo, readOnly, initialFilter = '' }) {
  const [tab, setTab] = useState('config');
  const [filter, setFilter] = useState(initialFilter);
  const [image, setImage] = useState(null);
  const [counts, setCounts] = useState({});

  const refresh = useCallback(() => { tabCounts().then(setCounts, () => {}); }, []);
  useEffect(refresh, [refresh, tab]);

  const openImage = (id) => { setImage(id); setTab('vulns'); };

  return (
    <div className="security">
      <div className="seg plain sub-tabs sec-tabs">
        {TABS.map(([k, label]) => (
          <button key={k} className={tab === k ? 'active' : ''} onClick={() => { setTab(k); if (k === 'vulns') setImage(null); }}>
            {label}{counts[k] > 0 && <span className="tab-count on">{counts[k]}</span>}
          </button>
        ))}
      </div>
      {tab === 'config' && <ConfigChecks filter={filter} onFilter={setFilter} />}
      {tab === 'vulns' && <Vulnerabilities demo={demo} readOnly={readOnly} openId={image} onOpen={setImage} />}
      {tab === 'updates' && <Updates readOnly={readOnly} onOpenImage={openImage} />}
      {tab === 'changes' && <Changes onOpenImage={openImage} />}
    </div>
  );
}
