import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ago, api, UnauthorizedError } from '../../api.js';
import { composeHref } from '../../router.js';
import { countChanges, diffLines, hunks, sideBySide } from '../../lineDiff.js';
import { useFocusTrap } from '../../hooks/useFocusTrap.js';
import RebuildModal from '../containers/RebuildModal.jsx';

export const KIND = { create: 'Created the project', adopt: 'Adopted into Compose', save: 'Saved', restore: 'Restored an earlier version', rollback: 'Put back by a rollback' };

const DIFF_KEY = 'captain-diff';
const HISTORY_KEY = 'captain-compose-history';
const WIDE = '(min-width: 1100px)';
const readPref = (key, fallback) => { try { return localStorage.getItem(key) || fallback; } catch { return fallback; } };
const keepPref = (key, value) => { try { localStorage.setItem(key, value); } catch { /* not kept */ } };

/** Whether a media query matches, following changes. */
function useMedia(query) {
  const [on, setOn] = useState(() => window.matchMedia?.(query).matches ?? false);
  useEffect(() => {
    const m = window.matchMedia?.(query);
    if (!m) return undefined;
    const change = () => setOn(m.matches);
    m.addEventListener('change', change);
    return () => m.removeEventListener('change', change);
  }, [query]);
  return on;
}

const gapText = (n) => `⋯ ${n} unchanged ${n === 1 ? 'line' : 'lines'}`;

function SideBySide({ lines }) {
  const rows = useMemo(() => sideBySide(lines), [lines]);
  const cell = (c, side) => (c
    ? <div className={`dl ${c.t}`}><span className="ln">{c.n}</span><span className="gut">{c.t === 'add' ? '+' : c.t === 'rem' ? '−' : ' '}</span>{c.s}</div>
    : <div className={`dl blank ${side}`}>{' '}</div>);
  return (
    <div className="diff compose-diff split" role="table" aria-label="Before and after">
      <div className="split-head" role="row"><span role="columnheader">Before</span><span role="columnheader">After</span></div>
      <pre>
        {rows.map((r, i) => (r.gap
          ? <div key={i} className="split-row" role="row"><div className="dl gap">{gapText(r.gap)}</div><div className="dl gap" /></div>
          : <div key={i} className="split-row" role="row">{cell(r.left, 'left')}{cell(r.right, 'right')}</div>))}
      </pre>
    </div>
  );
}

/**
 * Removed/added lines with old and new line numbers, unchanged stretches collapsed; on wide
 * screens before and after can sit side by side (the choice is remembered).
 */
export function ReviewDiff({ before, after, allowSplit = true }) {
  const lines = useMemo(() => hunks(diffLines(before, after)), [before, after]);
  const wide = useMedia(WIDE);
  const [pref, setPref] = useState(() => readPref(DIFF_KEY, 'split'));
  if (!lines.length) return <p className="muted small">No changes.</p>;
  const mode = wide && allowSplit ? pref : 'unified';
  const pick = (m) => { setPref(m); keepPref(DIFF_KEY, m); };
  const toggle = wide && allowSplit && (
    <div className="seg plain diff-mode" role="group" aria-label="Diff layout">
      {[['split', 'Side by side'], ['unified', 'Unified']].map(([k, label]) => (
        <button key={k} className={mode === k ? 'active' : ''} aria-pressed={mode === k} onClick={() => pick(k)}>{label}</button>
      ))}
    </div>
  );
  if (mode === 'split') return <>{toggle}<SideBySide lines={lines} /></>;
  return (
    <>{toggle}
    <div className="diff compose-diff">
      <pre>
        {lines.map((l, i) => (l.t === 'gap'
          ? <div key={i} className="dl gap"><span className="ln" /><span className="ln" />⋯ {l.skipped} unchanged {l.skipped === 1 ? 'line' : 'lines'}</div>
          : (
            <div key={i} className={`dl ${l.t}`}>
              <span className="ln">{l.a ?? ''}</span><span className="ln">{l.b ?? ''}</span>
              <span className="gut">{l.t === 'add' ? '+' : l.t === 'rem' ? '−' : ' '}</span>{l.s}
            </div>
          )))}
      </pre>
    </div>
    </>
  );
}

// Jump the caret to a 1-based line and scroll it into view.
export function goToLine(ta, line) {
  if (!ta || !line) return;
  const lines = ta.value.split('\n');
  const n = Math.min(Math.max(1, line), lines.length);
  const start = lines.slice(0, n - 1).reduce((sum, l) => sum + l.length + 1, 0);
  ta.focus();
  ta.setSelectionRange(start, start + lines[n - 1].length);
  const lh = parseFloat(getComputedStyle(ta).lineHeight) || 20;
  ta.scrollTop = Math.max(0, (n - 4) * lh);
}

// Insert text the way typing would, so the browser's own undo (Ctrl+Z) still works.
function insert(ta, text) {
  if (!document.execCommand?.('insertText', false, text)) {
    ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, 'end');
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

/** A plain textarea with line numbers: spaces for Tab, kept indentation on Enter. */
export function CodeArea({ value, onChange, readOnly, markLine, areaRef, onSaveKey, label, className = '' }) {
  const gutter = useRef(null);
  const count = value.split('\n').length;
  const onKeyDown = (e) => {
    const ta = e.currentTarget;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      onSaveKey?.();
      return;
    }
    if (readOnly) return;
    const { selectionStart: s, selectionEnd: end, value: v } = ta;
    const lineStart = v.lastIndexOf('\n', s - 1) + 1;
    if (e.key === 'Tab' && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      if (s === end && !e.shiftKey) { insert(ta, '  '); return; }
      // Indent or outdent every selected line by two spaces.
      const blockEnd = v.indexOf('\n', end - (end > s && v[end - 1] === '\n' ? 1 : 0));
      const stop = blockEnd < 0 ? v.length : blockEnd;
      const block = v.slice(lineStart, stop);
      const next = block.split('\n').map((l) => (e.shiftKey ? l.replace(/^ {1,2}/, '') : `  ${l}`)).join('\n');
      ta.setSelectionRange(lineStart, stop);
      insert(ta, next);
      ta.setSelectionRange(lineStart, lineStart + next.length);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && s === end) {
      const indent = /^ */.exec(v.slice(lineStart, s))[0];
      if (indent) {
        e.preventDefault();
        insert(ta, `\n${indent}`);
      }
    }
  };
  return (
    <div className={`code-area${readOnly ? ' readonly' : ''}${className ? ` ${className}` : ''}`}>
      <div className="code-gutter" ref={gutter} aria-hidden="true">
        {Array.from({ length: count }, (_, i) => (
          <div key={i} className={i + 1 === markLine ? 'mark' : undefined}>{i + 1}</div>
        ))}
      </div>
      <textarea
        ref={areaRef}
        value={value}
        readOnly={readOnly}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        onScroll={(e) => { if (gutter.current) gutter.current.scrollTop = e.currentTarget.scrollTop; }}
        spellCheck={false}
        autoCapitalize="off"
        autoComplete="off"
        wrap="off"
        aria-label={label}
      />
    </div>
  );
}

/** Review an earlier version against the file as it is now, then restore it. */
function RestoreDialog({ entry, current, canRebuild, onRestore, onClose }) {
  const ref = useRef(null);
  useFocusTrap(ref);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const go = async (rebuild) => {
    setBusy(true);
    try { await onRestore(entry, rebuild); } finally { setBusy(false); }
  };
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label="Restore an earlier version" ref={ref}>
        <div className="modal-head">
          <h2>Restore the version from {ago(entry.at)}</h2>
          <button className="ghost" onClick={onClose}>Close</button>
        </div>
        <div className="modal-body">
          <p className="muted small">
            How <code>{entry.file.split('/').pop()}</code> changes if you restore the text it had before this {entry.kind === 'save' ? 'save' : 'change'}.
            Restoring is recorded too, so you can undo it.
          </p>
          <ReviewDiff before={current} after={entry.content} allowSplit={false} />
        </div>
        <div className="modal-foot">
          <span />
          <div className="confirm-actions">
            <button className="ghost" onClick={onClose}>Cancel</button>
            {canRebuild && <button className="ghost" disabled={busy} onClick={() => go(true)}>Restore and rebuild</button>}
            <button disabled={busy} onClick={() => go(false)}>Restore</button>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function ComposeEditor({ project, fix = null, image = null, onUnauthorized }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [active, setActive] = useState(null);
  const [drafts, setDrafts] = useState({});
  const [proposal, setProposal] = useState(null);
  const [review, setReview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [markLine, setMarkLine] = useState(null);
  const [job, setJob] = useState(null);
  const [restore, setRestore] = useState(null);
  const [showHistory, setShowHistory] = useState(() => readPref(HISTORY_KEY, 'shown') !== 'hidden');
  const setHistory = (on) => { setShowHistory(on); keepPref(HISTORY_KEY, on ? 'shown' : 'hidden'); };
  const area = useRef(null);
  // A message set just before reloading (after a save or restore) survives that one reload only.
  const nextNotice = useRef('');
  const proposalKey = JSON.stringify({ fix, image });

  const fail = useCallback((e) => {
    if (e instanceof UnauthorizedError) onUnauthorized?.();
    else setError(e.message);
  }, [onUnauthorized]);

  const load = useCallback(async (withProposal = true) => {
    setError('');
    try {
      const d = await api.composeFiles(project, withProposal ? JSON.parse(proposalKey) : {});
      setData(d);
      const next = Object.fromEntries(d.files.filter((f) => typeof f.content === 'string').map((f) => [f.path, f.content]));
      const p = d.proposal;
      if (p?.ok) next[p.file] = p.content;
      setDrafts(next);
      setNotice(nextNotice.current);
      nextNotice.current = '';
      setProposal(p);
      setReview(null);
      setActive((cur) => p?.file || (cur && next[cur] !== undefined ? cur : d.files[0]?.path || null));
      setMarkLine(p?.line || null);
    } catch (e) {
      fail(e);
    }
  }, [project, proposalKey, fail]);

  useEffect(() => { load(true); }, [load]);

  // Point the caret at what a proposal changed, or at the line it couldn't change.
  useEffect(() => {
    if (proposal?.line && area.current) goToLine(area.current, proposal.line);
  }, [proposal, active]);

  const file = data?.files.find((f) => f.path === active) || null;
  const draft = file ? drafts[file.path] ?? file.content ?? '' : '';
  const dirtyFiles = data ? data.files.filter((f) => typeof f.content === 'string' && drafts[f.path] !== f.content) : [];
  const dirty = Boolean(file && typeof file.content === 'string' && draft !== file.content);

  useEffect(() => {
    if (!dirtyFiles.length) return undefined;
    const warn = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirtyFiles.length]);

  const edit = (text) => {
    setDrafts((d) => ({ ...d, [file.path]: text }));
    setReview(null);
    setMarkLine(null);
  };

  const startReview = async () => {
    if (!dirty || !data.editable) return;
    setBusy(true);
    setNotice('');
    const base = { file: file.path, before: file.content, after: draft };
    try {
      const r = await api.composeSave(project, { file: file.path, content: draft, baseHash: file.hash, dryRun: true });
      setReview({ ...base, ok: true, warnings: r.warnings || [] });
    } catch (e) {
      if (e instanceof UnauthorizedError) return onUnauthorized?.();
      setReview({ ...base, ok: false, status: e.status, error: e.message, line: e.line });
      if (e.line) setMarkLine(e.line);
    } finally {
      setBusy(false);
    }
    return undefined;
  };

  // After a save or restore the address drops any proposal, so reloading doesn't propose it again.
  const settle = async (message, jobId) => {
    nextNotice.current = message;
    if (jobId) setJob({ jobId, title: `Rebuild “${project}”` });
    if (fix || image) window.location.replace(composeHref(project));
    else await load(false);
  };

  const save = async (rebuild) => {
    setBusy(true);
    try {
      const r = await api.composeSave(project, { file: file.path, content: draft, baseHash: file.hash, rebuild });
      const counts = `+${r.changes.added} −${r.changes.removed}`;
      await settle(
        `Saved ${file.name} (${counts}).${r.rebuildError ? ` The rebuild didn't start: ${r.rebuildError}` : ''}`
          + (rebuild && !r.rebuildError ? ' Rebuilding; if it fails or turns unhealthy, the previous file and images are put back.' : '')
          + (!rebuild ? ' Rebuild the project to apply it.' : ''),
        r.jobId,
      );
    } catch (e) {
      if (e instanceof UnauthorizedError) return onUnauthorized?.();
      setReview((v) => ({ ...v, ok: false, status: e.status, error: e.message, line: e.line }));
    } finally {
      setBusy(false);
    }
    return undefined;
  };

  const openRestore = async (entry) => {
    try {
      const v = await api.composeVersion(project, entry.id);
      const current = data.files.find((f) => f.path === v.file)?.content ?? '';
      setRestore({ ...v, current });
    } catch (e) { fail(e); }
  };

  const doRestore = async (entry, rebuild) => {
    try {
      const r = await api.composeRestore(project, entry.id, rebuild);
      setRestore(null);
      await settle(
        `Restored ${entry.file.split('/').pop()} to the version from ${ago(entry.at)}.${r.rebuildError ? ` The rebuild didn't start: ${r.rebuildError}` : ''}${!rebuild ? ' Rebuild the project to apply it.' : ''}`,
        r.jobId,
      );
    } catch (e) {
      setRestore(null);
      fail(e);
    }
  };

  const discard = () => {
    if (!file) return;
    setDrafts((d) => ({ ...d, [file.path]: file.content }));
    setReview(null);
    setMarkLine(null);
    if (proposal?.file === file.path) setProposal(null);
  };

  if (!data) {
    return error ? <p className="banner" role="alert">{error}</p> : <p className="muted">Loading compose files…</p>;
  }

  const counts = file && dirty ? countChanges(diffLines(file.content, draft)) : null;
  const canEdit = data.editable && !file?.error;

  return (
    <div className="compose">
      <p className="muted small compose-where">
        <a href="#/compose">← Compose</a> · files of project <b>{project}</b> in <code>{data.dir}</code>
      </p>

      {error && <p className="banner" role="alert">{error}</p>}
      {notice && <p className="banner ok-banner compose-msg" role="status">{notice}</p>}

      {proposal && (proposal.ok ? (
        <div className="compose-note ok" role="status">
          <b>{proposal.title}</b>
          <span>
            Captain made this change in <code>{proposal.file.split('/').pop()}</code> ({proposal.changes.added} added, {proposal.changes.removed} removed).
            {data.editable
              ? ' Nothing is saved yet: review it, then save.'
              : ' It can’t be saved here (see below): copy the changed lines into the file yourself.'}
          </span>
          <button className="link small" onClick={discard}>Undo this change</button>
        </div>
      ) : (
        <div className="compose-note warn" role="status">
          <b>{proposal.title}</b>
          <span>
            Couldn't make this change automatically: {proposal.reason}.
            {proposal.line ? ` Make it by hand around line ${proposal.line}.` : ' Make it by hand below.'}
          </span>
        </div>
      ))}

      {!data.editable && data.reason && (
        <div className="compose-note">
          <b>View only</b>
          <span>{data.reason}</span>
        </div>
      )}

      <div className={`compose-layout ${showHistory ? '' : 'no-aside'}`}>
      <div className="compose-main">
      {!showHistory && (
        <button className="ghost small-btn compose-show-history" onClick={() => setHistory(true)}>History ({data.history.length})</button>
      )}
      <section className="panel compose-panel">
        <div className="panel-head">
          {data.files.length > 1 ? (
            <div className="seg plain" role="tablist" aria-label="Project files">
              {data.files.map((f) => (
                <button key={f.path} role="tab" aria-selected={f.path === active} className={f.path === active ? 'active' : ''}
                  title={f.path} onClick={() => { setActive(f.path); setReview(null); }}>
                  {f.name}{f.missing ? ' (new)' : ''}{drafts[f.path] !== undefined && drafts[f.path] !== f.content ? ' •' : ''}
                </button>
              ))}
            </div>
          ) : <h2 title={file?.path}>{file?.name}</h2>}
          <span className="muted small compose-state">
            {file?.error ? '' : !dirty ? (canEdit ? 'No unsaved changes' : '') : `${canEdit ? 'Unsaved' : 'Shown here only'}: +${counts.added} −${counts.removed}`}
          </span>
          {canEdit && (
            <span className="compose-buttons">
              <button className="ghost" disabled={!dirty || busy} onClick={discard}>Discard</button>
              <button disabled={!dirty || busy} onClick={startReview} title="Check the file and show what changes (Ctrl+S)">
                {busy && !review ? 'Checking…' : 'Review changes'}
              </button>
            </span>
          )}
        </div>

        {file?.error ? (
          <p className="err-text">{file.error}</p>
        ) : (
          <CodeArea
            value={draft}
            onChange={edit}
            readOnly={!canEdit}
            markLine={markLine}
            areaRef={area}
            onSaveKey={startReview}
            label={`${file?.name} of project ${project}`}
          />
        )}

        {file?.kind === 'env' && (
          <p className="muted small compose-git">
            {file.missing ? 'This project has no .env yet: anything you save here creates it. ' : ''}
            Compose fills <code>{'${VARIABLES}'}</code> in the compose file from these values. They often hold passwords:
            only admins can open this page, and earlier versions are kept in Captain’s database so you can undo a change.
          </p>
        )}
        {data.git && (
          <p className="muted small compose-git">
            This folder is a git repository: commit your change there too, or it shows up as a local modification.
          </p>
        )}
      </section>

      {review && review.file === file?.path && (
        <section className="panel" aria-label="Review changes">
          <div className="panel-head">
            <h2>Review</h2>
            {review.ok
              ? <span className="ok-text small">docker compose config accepts it</span>
              : <span className="bad-text small">{review.status === 409 ? 'Changed on disk' : 'Not saved'}</span>}
          </div>
          {!review.ok && (
            <div className="banner compose-err" role="alert">
              <pre>{review.error}</pre>
              <div className="confirm-actions">
                {review.line && <button className="ghost small-btn" onClick={() => goToLine(area.current, review.line)}>Go to line {review.line}</button>}
                {review.status === 409 && (
                  <button className="ghost small-btn" onClick={() => window.confirm('Load the file as it is on disk now? Your unsaved changes are lost.') && load(false)}>
                    Load the current file
                  </button>
                )}
              </div>
            </div>
          )}
          {review.warnings?.length > 0 && <pre className="muted small compose-warn">{review.warnings.join('\n')}</pre>}
          <ReviewDiff before={review.before} after={review.after} />
          <div className="confirm-actions compose-actions">
            <button className="ghost" onClick={() => setReview(null)}>Keep editing</button>
            {review.ok && data.canRebuild && (
              <button className="ghost" disabled={busy} onClick={() => save(true)}
                title="Save, then run docker compose up -d --build. If it fails or turns unhealthy, the previous file and images are put back.">
                Save and rebuild
              </button>
            )}
            {review.ok && <button disabled={busy} onClick={() => save(false)}>Save</button>}
          </div>
          {review.ok && (
            <p className="muted small">
              The previous version is kept, so you can restore it below.{data.canRebuild ? ' Save and rebuild applies it now and rolls back automatically if the project fails its health check.' : ''}
            </p>
          )}
        </section>
      )}

      </div>
      {showHistory && (
      <aside className="compose-aside">
      <section className="panel">
        <div className="panel-head">
          <h2>History</h2><span className="muted small">the last 20 changes made here</span>
          <button className="ghost small-btn compose-hide-history" onClick={() => setHistory(false)} title="Give the editor the full width">Hide</button>
        </div>
        {data.history.length === 0 ? (
          <p className="muted small">No changes made through Captain yet.</p>
        ) : (
          <ul className="compose-history">
            {data.history.map((h) => (
              <li key={h.id}>
                <span><b>{KIND[h.kind] || h.kind}</b> <code>{h.file.split('/').pop()}</code> <span className="muted small">+{h.added} −{h.removed} · {ago(h.at)}</span></span>
                {data.editable && h.kind !== 'create' && h.kind !== 'adopt' && <button className="link small" onClick={() => openRestore(h)}>Review and restore the version before this</button>}
              </li>
            ))}
          </ul>
        )}
      </section>
      </aside>
      )}
      </div>

      {restore && (
        <RestoreDialog entry={restore} current={restore.current} canRebuild={data.canRebuild} onRestore={doRestore} onClose={() => setRestore(null)} />
      )}
      {job && <RebuildModal project={project} existingJob={job.jobId} title={job.title} onClose={() => setJob(null)} />}
    </div>
  );
}
