import { StatStrip } from '../layout/TopBar.jsx';

const TONE = { critical: 'bad', high: 'bad', medium: 'warn' };

/** The critical/high/medium/low totals across all in-use images, as one line. */
export function SeverityTally({ images }) {
  const totals = (images || []).reduce((t, i) => {
    if (i.counts) for (const k of Object.keys(t)) t[k] += i.counts[k] || 0;
    if (i.status === 'done') t.fixable += i.fixable || 0;
    return t;
  }, { critical: 0, high: 0, medium: 0, low: 0, fixable: 0 });
  const scanned = (images || []).filter((i) => i.status === 'done').length;
  return (
    <div className="panel strip-panel">
      <StatStrip items={[
        ...['critical', 'high', 'medium', 'low'].map((k) => ({ label: k, value: totals[k], tone: totals[k] ? TONE[k] : undefined })),
        { label: 'Fixable', value: totals.fixable },
        { label: 'Scanned', value: <>{scanned}<small> / {(images || []).length} images</small></> },
      ]} />
    </div>
  );
}
