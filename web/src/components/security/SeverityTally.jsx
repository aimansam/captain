const SHORT = { critical: 'C', high: 'H', medium: 'M', low: 'L' };

/** The critical/high/medium/low totals across all in-use images. */
export function SeverityTally({ images }) {
  const totals = (images || []).reduce((t, i) => {
    if (i.counts) for (const k of Object.keys(t)) t[k] += i.counts[k] || 0;
    return t;
  }, { critical: 0, high: 0, medium: 0, low: 0 });
  const scanned = (images || []).filter((i) => i.status === 'done').length;
  return (
    <div className="cards">
      {Object.keys(SHORT).map((k) => (
        <div key={k} className={`card sev-card ${k === 'critical' ? 'high' : k}`}>
          <span className="label">{k}</span>
          <span className="value">{totals[k]}</span>
          <span className="hint">across {scanned} scanned {scanned === 1 ? 'image' : 'images'}</span>
        </div>
      ))}
    </div>
  );
}
