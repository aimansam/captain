import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api.js';
import { useAccess } from '../../hooks/useAccess.js';
import { href } from '../../router.js';
import { Chevron } from '../layout/Icons.jsx';
import Section from '../layout/Section.jsx';
import { fmtDay, ScoreChange, ScoreRing, Trend, WORD } from './Score.jsx';

const PART_HINT = {
  config: 'Risky container settings: published databases, privileged mode, the Docker socket, running as root.',
  vulns: 'Vulnerabilities in the images in use: most for critical ones with a fix that can be reached from the network.',
  upkeep: 'Newer builds waiting, end-of-life base systems, and images not scanned yet.',
  daemon: 'Settings of the Docker daemon itself.',
};

function useScore() {
  const [score, setScore] = useState(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try { setScore(await api.securityScore()); setError(''); } catch (e) { setError(e.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  return { score, error, load };
}

/** One of the parts the score is made of: how much it takes off, and what in it does. */
function Part({ part }) {
  const [open, setOpen] = useState(false);
  const tone = part.risk > 25 ? 'bg-bad-fill' : part.risk > 10 ? 'bg-warn-fill' : 'bg-ok-fill';
  return (
    <div className="part">
      <button className="part-head" onClick={() => setOpen(!open)} disabled={!part.items.length} aria-expanded={open}>
        <Chevron open={open} />
        <span className="part-name">{part.label}</span>
        <span className="part-bar" aria-hidden="true"><i className={tone} style={{ width: `${part.risk}%` }} /></span>
        <span className="part-pts">{part.risk ? `−${part.risk}%` : 'nothing'}</span>
      </button>
      {open && (
        <div className="part-body">
          <p className="muted small">{PART_HINT[part.key]}</p>
          <ul className="score-items">
            {part.items.map((i) => (
              <li key={`${i.label}|${i.detail}`}>
                <span className="min-w-0">
                  <a href={href(...i.to)}>{i.label}</a>
                  <span className="muted small"> {i.detail}</span>
                </span>
                <span className="pts">−{i.risk}%</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** What the score can't know yet: each with what to do about it. */
function gapsOf(score, admin) {
  const { images, scanned, oldScans, updatesChecked } = score.coverage;
  const of = (n, one, many) => `${n} of ${images} images ${n === 1 ? one : many}`;
  return [
    images > scanned && {
      key: 'unscanned', text: of(images - scanned, 'isn’t scanned yet', 'aren’t scanned yet'),
      detail: 'Their vulnerabilities aren’t counted.', to: href('security', 'vulns'), action: 'Scan them',
    },
    oldScans > 0 && {
      key: 'old', text: of(oldScans, 'was last scanned more than a week ago', 'were last scanned more than a week ago'),
      detail: (
        <>
          Vulnerabilities found since aren’t counted.
          {score.rescanHours === 0 && admin && <> You can <a href={href('settings')}>have Captain scan them every day</a>.</>}
        </>
      ),
      to: href('security', 'vulns'), action: 'Scan again',
    },
    images > updatesChecked && {
      key: 'unchecked', text: of(images - updatesChecked, 'isn’t checked for updates yet', 'aren’t checked for updates yet'),
      detail: 'A newer build isn’t counted.', to: href('security', 'updates'), action: 'Check them',
    },
  ].filter(Boolean);
}

export default function SecurityOverview() {
  const { score, error, load } = useScore();
  const { admin } = useAccess();
  const [how, setHow] = useState(false);
  if (error) return <p className="banner">{error}</p>;
  if (!score) return <p className="muted">Working out the score…</p>;
  const gaps = gapsOf(score, admin);
  const partLabel = (key) => score.parts.find((p) => p.key === key)?.label;

  return (
    <>
      <div className="mb-4 grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.9fr)]">
        <section className="score-hero h-full rounded-box bg-card p-5 shadow-card">
          <div className="flex items-center gap-5 xl:min-h-[12.5rem]">
            <ScoreRing score={score.score} grade={score.grade} />
            <div className="min-w-0 flex-1">
              <span className="block text-sm text-quiet">Security score</span>
              <h2 className="text-2xl leading-tight font-semibold tracking-tight">{WORD[score.grade]}, grade {score.grade}</h2>
              {score.change && <ScoreChange delta={score.change.delta} since={score.change.from} />}
              <div className="mt-3 max-w-60"><Trend history={score.history} /></div>
            </div>
          </div>
          {score.rescoredOn && (
            <p className="mt-4 mb-0 text-sm text-quiet">Captain works out the score differently since {fmtDay(score.rescoredOn)}, so earlier days (the faint line) don’t compare.</p>
          )}
        </section>

        <Section
          title="What lowers the score" className="mb-0! h-full"
          actions={(
            <>
              <button className="link small" aria-expanded={how} onClick={() => setHow(!how)}>{how ? 'Hide how it works' : 'How the score works'}</button>
              <button className="btn btn-sm score-refresh" onClick={load}>Refresh</button>
            </>
          )}
        >
          {how && (
            <p className="muted small how">
              The score starts at 100, and every problem takes a percentage of what is left: 20% and then 10% leave 72. How much
              depends on how serious it is, how many there are, whether a fix exists and whether the container can be reached
              from your network. More of the same problem takes more, but each one less than the last. Accepted findings (the
              ignore label) and stopped containers cost nothing. Clean containers don't make up for a bad one. Grades: A 90+,
              B 75+, C 60+, D 45+.
            </p>
          )}
          {score.parts.map((p) => <Part key={p.key} part={p} />)}
        </Section>
      </div>

      {score.fixFirst.length > 0 && (
        <Section title="Fix first" hint="What takes the most off your score, worst first.">
          <ol className="todo fix-first">
            {score.fixFirst.map((i) => (
              <li key={`${i.part}|${i.label}|${i.detail}`}>
                <span className="todo-what">
                  <b>{i.label}</b>
                  <span>{i.detail}</span>
                </span>
                <span className="ff-part">{partLabel(i.part)}</span>
                <span className="pts">−{i.risk}%</span>
                <a className="btn btn-sm ff-go" href={href(...i.to)}>{i.noFix ? 'Review' : 'Fix'}</a>
              </li>
            ))}
          </ol>
        </Section>
      )}

      {gaps.length > 0 && (
        <Section title="Not in the score yet" hint="What Captain hasn’t looked at, so the score can’t count it.">
          <ul className="todo">
            {gaps.map((g) => (
              <li key={g.key}>
                <span className="todo-what"><b>{g.text}</b><span>{g.detail}</span></span>
                <a className="btn btn-sm" href={g.to}>{g.action}</a>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}
