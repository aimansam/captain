import { useState } from 'react';
import { go } from '../../router.js';
import Changes from './Changes.jsx';
import SecurityOverview from './SecurityOverview.jsx';
import ConfigChecks from './ConfigChecks.jsx';
import Updates from '../deploy/Updates.jsx';
import Vulnerabilities from './Vulnerabilities.jsx';

/** The Security pages; which one comes from the URL (#/security/<page>[/<imageId>]). */
export default function SecurityView({ demo, readOnly, page, imageId, check, container, initialFilter = '' }) {
  const [filter, setFilter] = useState(initialFilter);
  const openImage = (id) => (id ? go('security', 'vulns', id) : go('security', 'vulns'));

  return (
    <div className="security">
      {page === 'overview' && <SecurityOverview />}
      {page === 'config' && <ConfigChecks filter={filter} onFilter={setFilter} check={check} container={container} />}
      {page === 'vulns' && <Vulnerabilities demo={demo} readOnly={readOnly} openId={imageId} onOpen={openImage} />}
      {page === 'updates' && <Updates onOpenImage={openImage} />}
      {page === 'changes' && <Changes readOnly={readOnly} onOpenImage={openImage} />}
    </div>
  );
}
