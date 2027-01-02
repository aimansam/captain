/**
 * A panel with a heading: what it lists and how many, one line that explains it under the name, and
 * its buttons at the right (below the name when there is no room beside it).
 */
export default function Section({ title, count, hint, actions, className = '', children }) {
  return (
    <section className={`panel sec ${className}`}>
      <div className="sec-head">
        <div className="sec-text">
          <h2>{title}{count != null && <span className="sec-count">{count}</span>}</h2>
          {hint && <p>{hint}</p>}
        </div>
        {actions && <div className="sec-actions">{actions}</div>}
      </div>
      {children}
    </section>
  );
}
