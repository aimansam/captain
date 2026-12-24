/** A row of toggle chips that filter a list; `items` are [key, label, count?, tone?]. */
export default function FilterChips({ items, value, onChange, label = 'Filter' }) {
  return (
    <div className="fchips" role="group" aria-label={label}>
      {items.map(([k, text, n, tone]) => (
        <button key={k} className={`fchip ${tone || ''} ${value === k ? 'active' : ''}`} aria-pressed={value === k} onClick={() => onChange(k)}>
          {text}{n != null && <span className="fchip-n">{n}</span>}
        </button>
      ))}
    </div>
  );
}
