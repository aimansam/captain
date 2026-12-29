// Webhook alerts for high config findings that are new: a privileged container someone just started,
// the Docker socket added to a service. Each one is reported once, for as long as it stays.
import { createStateDoc } from '../core/db.js';
import { findingKeys, describeKey } from './review.js';

// A container that is gone may only be getting recreated, or be down for a nightly backup: its
// findings aren't new when it is back.
const REMEMBER_MS = 7 * 86_400_000;
// While Compose recreates a container, the old one is called <id>_<name> for a moment.
const TEMP_NAME = /^[0-9a-f]{12}_/;

export function createFindingAlerts({ dataDir = null, notify, now = Date.now }) {
  const doc = createStateDoc(dataDir, 'config-alerts', { fallback: null, migrate: false });
  const saved = doc.read();
  let known = saved?.known && typeof saved.known === 'object' ? new Map(Object.entries(saved.known)) : null;

  let saveAt = 0;

  /**
   * Compare the high findings of now with those already known, and report the new ones.
   * @param containers [{ name, running, findings }], only containers whose settings could be read
   * @returns the findings it reported
   */
  function check(containers) {
    const seen = containers.filter((c) => !TEMP_NAME.test(c.name));
    const names = new Set(seen.map((c) => c.name));
    const highOf = (list) => list.flatMap((c) => findingKeys(c.name, c.findings.filter((f) => !f.ignored && f.severity === 'high')));
    const open = new Set(highOf(seen));
    const at = now();

    // The first look only learns what is there: a new install shouldn't start with a list of alarms.
    const first = !known;
    const next = new Map();
    for (const [key, last] of known || []) {
      if (open.has(key)) next.set(key, at);
      // Its container is there without it: fixed or accepted, so it is news if it comes back.
      else if (!names.has(describeKey(key).name) && at - last < REMEMBER_MS) next.set(key, last);
    }
    let fresh = [];
    if (first) for (const key of open) next.set(key, at);
    else {
      // Findings on a stopped container are reported when it first runs.
      fresh = highOf(seen.filter((c) => c.running)).filter((k) => !next.has(k));
      for (const key of fresh) next.set(key, at);
    }
    const changed = !known || next.size !== known.size || [...next.keys()].some((k) => !known.has(k));
    // Dates alone move on every look: write those once in a while, not every few minutes.
    if (changed || at - saveAt > 6 * 3_600_000) {
      doc.write({ known: Object.fromEntries(next) });
      saveAt = at;
    }
    known = next;
    const findings = fresh.map((k) => {
      const d = describeKey(k);
      return { container: d.name, check: d.check, title: d.title, severity: d.severity, detail: d.detail };
    });
    if (findings.length) notify({ type: 'config_findings', findings });
    return findings;
  }

  return { check };
}
