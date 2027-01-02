import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import ChangePassword from './ChangePassword.jsx';
import { ChevronDown, LogOut } from './Icons.jsx';
import TextSize from './TextSize.jsx';
import { ThemeChoice } from './ThemeToggle.jsx';

const ROW = 'w-full justify-start rounded-lg border-0 bg-transparent px-2.5 py-2 text-body hover:bg-raised';

/** Who is signed in and as what, with what is theirs: theme, text size, password, signing out. */
export default function AccountMenu({ user, role, canChange, onLogout }) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState(false);
  const box = useRef(null);
  const name = user || 'Account';

  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (!box.current?.contains(e.target)) setOpen(false); };
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      setOpen(false);
      box.current?.querySelector('button')?.focus();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  return (
    <div className="relative" ref={box}>
      <button className="account-btn h-9.5 gap-2 rounded-full border-0 bg-transparent py-0 pr-2 pl-1 text-body hover:bg-card" aria-haspopup="true" aria-expanded={open}
        title={user ? `Signed in as ${user}, ${role}` : undefined} onClick={() => setOpen(!open)}>
        <span aria-hidden="true" className="grid size-7.5 place-items-center rounded-full bg-idle text-sm font-semibold uppercase">{name[0]}</span>
        <span className="account-name max-w-32 truncate"><span className="sr-only">Account: </span>{name}</span>
        <ChevronDown />
      </button>
      {open && (
        <div role="group" aria-label="Account" className="account-menu pop absolute top-full right-0 z-30 mt-2 w-72 rounded-box bg-card p-2 shadow-pop">
          <div className="px-2.5 pt-1.5 pb-3">
            <b className="block truncate font-semibold">{name}</b>
            {role && <span className="text-sm text-quiet capitalize">{role}</span>}
          </div>
          <div className="grid gap-3 border-0 border-t border-solid border-line px-2.5 py-3">
            <div className="grid gap-1.5"><span className="text-sm text-quiet">Theme</span><ThemeChoice /></div>
            <div className="grid gap-1.5"><span className="text-sm text-quiet">Text size</span><TextSize /></div>
          </div>
          <div className="border-0 border-t border-solid border-line pt-2">
            {canChange && <button className={ROW} onClick={() => { setOpen(false); setPassword(true); }}>Change your password</button>}
            <button className={ROW} onClick={onLogout}><LogOut /> Log out</button>
          </div>
        </div>
      )}
      {/* Outside the header, which would otherwise hold the window inside itself. */}
      {password && createPortal(<ChangePassword user={user} onClose={() => setPassword(false)} />, document.body)}
    </div>
  );
}
