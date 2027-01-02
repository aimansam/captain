// The security score as the Dashboard and Security → Overview both show it.
const RING = { A: 'text-ok-fill', B: 'text-ok-fill', C: 'text-warn-fill', D: 'text-bad-fill', F: 'text-bad-fill' };
export const WORD = { A: 'Strong', B: 'Good', C: 'Fair', D: 'Weak', F: 'Poor' };
export const fmtDay = (d) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/** A circle filled as far as the score, with the number in it. */
export function ScoreRing({ score, grade }) {
  return (
    <span className="relative grid flex-none place-items-center" role="img" aria-label={`Security score ${score} of 100, grade ${grade}`}>
      <svg viewBox="0 0 100 100" className="size-34 -rotate-90" fill="none" strokeWidth="8" aria-hidden="true">
        <circle cx="50" cy="50" r="45" className="stroke-idle" />
        {score > 0 && <circle cx="50" cy="50" r="45" pathLength="100" strokeDasharray={`${score} 100`} strokeLinecap="round" className={RING[grade]} stroke="currentColor" />}
      </svg>
      <span className="absolute text-center">
        <b className="block text-[2.6rem] leading-none font-bold tracking-tight tabular-nums">{score}</b>
        <span className="text-sm text-quiet">of 100</span>
      </span>
    </span>
  );
}

/** "+3 since Dec 26" */
export function ScoreChange({ delta, since }) {
  return (
    <span className="block pt-0.5 text-sm text-quiet">
      <b className={`font-semibold ${delta > 0 ? 'text-ok' : delta < 0 ? 'text-bad' : ''}`}>{delta > 0 ? '+' : ''}{delta}</b> since {fmtDay(since)}
    </span>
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
