/**
 * One setting: its name and what it does at the left, its control at the right (below when there is
 * no room, except a switch). `id` is the control's; a control made of several parts has none and
 * names itself. `code` is the setting's key in .env.
 */
export default function Field({ id, label, help, code, dirty = false, flip = false, children }) {
  return (
    <div className={`set-field ${dirty ? 'dirty' : ''} ${flip ? 'flip' : ''}`}>
      <div className="set-label">
        {id ? <label htmlFor={id}>{label}</label> : <b>{label}</b>}
        {help && <span>{help}</span>}
        {code && <code>{code}</code>}
      </div>
      <div className="set-input">{children}</div>
    </div>
  );
}
