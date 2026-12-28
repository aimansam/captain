import { useState } from 'react';

// navigator.clipboard only exists on HTTPS and localhost, and a browser can refuse it there too;
// Captain is often opened over plain HTTP on a LAN. Then the old way: copy from a selected field.
async function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) {
    try { await navigator.clipboard.writeText(text); return; } catch { /* refused: the old way */ }
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  // In an open dialog, a field outside it can't be selected.
  (document.activeElement?.closest('dialog, [role="dialog"]') || document.body).appendChild(ta);
  ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  if (!ok) throw new Error('copy failed');
}

/** Copies `text` and says whether it worked. */
export default function CopyButton({ text, label = 'Copy' }) {
  const [state, setState] = useState('');
  const copy = async () => {
    try { await copyText(text); setState('Copied'); } catch { setState('Select and copy it'); }
    setTimeout(() => setState(''), 1600);
  };
  return <button type="button" className="ghost small-btn" aria-live="polite" onClick={copy}>{state || label}</button>;
}
