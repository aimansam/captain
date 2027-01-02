/** An on/off switch that acts at once or fills a form. Name it with `label`, or with a <label> for its `id`. */
export default function Switch({ id, checked, onChange, disabled = false, label, title }) {
  return (
    <button type="button" role="switch" id={id} aria-checked={Boolean(checked)} aria-label={label} className="switch"
      disabled={disabled} title={title} onClick={() => onChange(!checked)} />
  );
}
