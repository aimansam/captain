import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useAccess } from '../../hooks/useAccess.js';
import { href } from '../../router.js';
import { Chevron } from '../layout/Icons.jsx';

const TONE = { A: 'ok', B: 'ok', C: 'warn', D: 'bad', F: 'bad' };
const WORD = { A: 'Strong', B: 'Good', C: 'Fair', D: 'Weak', F: 'Poor' };
const PART_HINT = {
  config: 'Risky container settings: published databases, privileged mode, the Docker socket, running as root.',
  vulns: 'Fixable vulnerabilities in the images in use, weighted by how reachable their containers are.',
  upkeep: 'Newer builds waiting, end-of-life base systems, and images not scanned yet.',
  daemon: 'Settings of the Docker daemon itself.',
};
const fmtDate = (d) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

function useScore() {
  const [score, setScore] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try { setScore(await api.securityScore()); setError(''); } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  return { score, error, load };
}

function Ring({ value, grade, size = 132 }) {
  const r = size / 2 - 9;
  const c = 2 * Math.PI * r;
  return (
    <svg className={`ring t-${TONE[grade]}`} width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={`Score ${value} of 100`}>
      <circle cx={size / 2} cy={size / 2} r={r} className="ring-track" />
      <circle cx={size / 2} cy={size / 2} r={r} className="ring-value"
        strokeDasharray={`${(c * value) / 100} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      <text x="50%" y="47%" className="ring-num">{value}</text>
      <text x="50%" y="67%" className="ring-of">of 100</text>
    </svg>
  );
}

export function Trend({ history }) {
  if (!history || history.length < 2) return null;
  const w = 220;
  const h = 44;
  const lo = Math.min(...history.map((d) => d.score)) - 3;
  const hi = Math.max(...history.map((d) => d.score)) + 3;
  const x = (i) => (i / (history.length - 1)) * w;
  const y = (s) => h - ((s - lo) / Math.max(1, hi - lo)) * h;
  const pts = history.map((d, i) => `${x(i).toFixed(1)},${y(d.score).toFixed(1)}`);
  const last = history[history.length - 1];
  // Days scored another way are drawn faintly, up to where today's way starts.
  const start = Math.max(0, history.findIndex((d) => (d.v || 1) === (last.v || 1)));
  return (
    <svg className="trend" width={w} height={h + 4} viewBox={`0 -2 ${w} ${h + 4}`} role="img"
      aria-label={`Score over the last ${history.length} days, from ${history[0].score} to ${last.score}`}>
      {start > 1 && <polyline className="before" points={pts.slice(0, start).join(' ')} />}
      <polyline points={pts.slice(start).join(' ')} />
      <circle cx={x(history.length - 1)} cy={y(last.score)} r="3" />
    </svg>
  );
}

/** Why the grade is lower than its number says. */
function GradeLimit({ limit }) {
  const shown = limit.images.slice(0, 3);
  const more = limit.images.length - shown.length;
  return (
    <p className="small">
      Held at {limit.grade}: {shown.map((i, k) => (
        <span key={i.imageId}>{k > 0 && ', '}<a href={href('security', 'vulns', i.imageId)}>{i.name}</a> ({i.critical} critical)</span>
      ))}{more > 0 && ` and ${more} more`} can be reached from your network.
    </p>
  );
}

function Part({ part }) {
  const [open, setOpen] = useState(false);
  const pct = Math.round((part.lost / part.max) * 100);
  return (
    <div className="part">
      <button className="part-head" onClick={() => setOpen(!open)} disabled={!part.items.length} aria-expanded={open}>
        <Chevron open={open} />
        <span className="part-name">{part.label}</span>
        <span className="part-bar"><span style={{ width: `${100 - pct}%` }} className={pct > 50 ? 'bad' : pct > 20 ? 'warn' : 'ok'} /></span>
        <span className="part-pts">{part.lost ? `−${part.lost}` : 'full marks'}<span className="muted"> / {part.max}</span></span>
      </button>
      {open && (
        <div className="part-body">
          <p className="muted small">{PART_HINT[part.key]}</p>
          <ul className="score-items">
            {part.items.map((i) => (
              <li key={`${i.label}|${i.detail}`}>
                <a href={href(...i.to)}>{i.label}</a>
                <span className="muted small">{i.detail}</span>
                <span className="pts">−{i.points}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export default function SecurityOverview() {
  const { score, error, load } = useScore();
  const { admin } = useAccess();
  const [how, setHow] = useState(false);
  if (error) return <p className="banner">{error}</p>;
  if (!score) return <p className="muted">Working out the score…</p>;
  const unscanned = score.coverage.images - score.coverage.scanned;
  const unchecked = score.coverage.images - score.coverage.updatesChecked;

  return (
    <>
      <section className="panel score-hero">
        <Ring value={score.score} grade={score.grade} />
        <div className="score-text">
          <div className="score-title">
            <span className={`grade big g-${score.grade}`}>{score.grade}</span>
            <h2>{WORD[score.grade]}</h2>
          </div>
          {score.gradeLimit && <GradeLimit limit={score.gradeLimit} />}
          {score.change && (
            <p className="small">
              <b className={score.change.delta > 0 ? 'ok-text' : score.change.delta < 0 ? 'bad-text' : ''}>
                {score.change.delta > 0 ? '+' : ''}{score.change.delta}
              </b>
              <span className="muted"> since {fmtDate(score.change.from)}</span>
            </p>
          )}
          <Trend history={score.history} />
          {score.rescoredOn && (
            <p className="small muted">Captain works out the score differently since {fmtDate(score.rescoredOn)}, so earlier days (the faint line) don’t compare.</p>
          )}
          {unscanned > 0 && (
            <p className="small muted">
              {unscanned} of {score.coverage.images} images {unscanned === 1 ? "isn't" : "aren't"} scanned yet, so their vulnerabilities aren't counted.{' '}
              <a href={href('security', 'vulns')}>Scan them</a>
            </p>
          )}
          {score.coverage.oldScans > 0 && (
            <p className="small muted">
              {score.coverage.oldScans} of {score.coverage.images} images {score.coverage.oldScans === 1 ? 'was' : 'were'} last scanned more than a week ago, so vulnerabilities found since aren’t counted.{' '}
              <a href={href('security', 'vulns')}>Scan them again</a>
              {score.rescanHours === 0 && admin && <>, or <a href={href('settings')}>have Captain do it every day</a></>}
            </p>
          )}
          {unchecked > 0 && (
            <p className="small muted">
              {unchecked} of {score.coverage.images} images {unchecked === 1 ? "isn't" : "aren't"} checked for updates yet, so a newer build isn't counted.{' '}
              <a href={href('security', 'updates')}>Check them</a>
            </p>
          )}
        </div>
        <button className="ghost score-refresh" onClick={load}>Refresh</button>
      </section>

      {score.fixFirst.length > 0 && (
        <section className="panel">
          <div className="panel-head">
            <h2>Fix first</h2>
            <span className="muted small">most urgent first, with what each costs now</span>
          </div>
          <ol className="fix-first">
            {score.fixFirst.map((i) => (
              <li key={`${i.part}|${i.label}|${i.detail}`}>
                <span className={`part-dot ${i.part}`} title={score.parts.find((p) => p.key === i.part)?.label} />
                <span className="ff-what">
                  <b>{i.label}</b>
                  <span className="muted small">{i.detail}</span>
                </span>
                <span className="pts">−{i.points}</span>
                <a className="ff-go" href={href(...i.to)}>Fix →</a>
              </li>
            ))}
          </ol>
        </section>
      )}

      <section className="panel">
        <div className="panel-head">
          <h2>Where the points go</h2>
          <button className="link small" onClick={() => setHow(!how)}>{how ? 'Hide' : 'How the score works'}</button>
        </div>
        {how && (
          <p className="muted small how">
            The score starts at 100. Each part can lose at most its share (35 for settings, 35 for vulnerabilities, 20 for
            upkeep, 10 for the daemon), and the first problems in a part cost the most, so one messy area can't zero
            everything. Accepted findings (the ignore label) cost nothing. Vulnerabilities count when a fix exists, and
            weigh more on containers reachable from your network. Grades: A 90+, B 75+, C 60+, D 45+.
            The grade stays at B while an image with a critical vulnerability, fixable or not, can be reached from your network.
          </p>
        )}
        {score.parts.map((p) => <Part key={p.key} part={p} />)}
      </section>
    </>
  );
}
