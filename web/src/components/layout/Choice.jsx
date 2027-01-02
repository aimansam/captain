/**
 * A few options side by side, one of them on. `options` are [key, what it shows, its name when that
 * isn't what it shows].
 */
export default function Choice({ label, value, options, onChange }) {
  return (
    <div role="group" aria-label={label} className="flex rounded-lg bg-idle p-0.5">
      {options.map(([key, body, name]) => (
        <button key={key} type="button" aria-pressed={value === key} aria-label={name} title={name} onClick={() => onChange(key)}
          className={`h-8 flex-1 rounded-md px-2.5 text-sm ${value === key ? 'bg-card text-body shadow-card' : 'bg-transparent text-quiet hover:text-body'}`}>
          {body}
        </button>
      ))}
    </div>
  );
}
