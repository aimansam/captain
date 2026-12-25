import { useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import { useFocusTrap } from '../../hooks/useFocusTrap.js';
import { PasswordForm } from './PasswordPanel.jsx';
import { ContainerFields, FollowRestart, ReviewContainer } from './ContainerPanel.jsx';
import { containerBody, containerDirty, containerForm } from '../../settings.js';

const STEPS = [
  ['password', 'Password'],
  ['projects', 'Projects'],
  ['scanning', 'Scans and updates'],
  ['access', 'Access'],
  ['review', 'Finish'],
];
const SCAN_CHOICES = [['0', 'Only when I press Scan'], ['6', 'Every 6 hours'], ['12', 'Every 12 hours'], ['24', 'Once a day'], ['168', 'Once a week']];
const HOURS = Array.from({ length: 24 }, (_, h) => h);

/**
 * The first setup, shown once after the first sign-in of a new install: the password, which
 * projects Captain sees, scans and updates, and how it's reached. Everything can be changed later
 * on the Settings page; Skip marks it done.
 */
export default function Onboarding({ data, onClose }) {
  const ref = useRef(null);
  const [review, setReview] = useState(null);
  // The review dialog on top keeps the focus while it's open.
  useFocusTrap(ref, !review);
  const [step, setStep] = useState(0);
  const [pwDone, setPwDone] = useState(Boolean(data.password?.changedHere));
  const [info, setInfo] = useState(null);
  const [form, setForm] = useState(null);
  const item = (k) => data.items.find((i) => i.key === k);
  const [scan, setScan] = useState(String(item('SCAN_INTERVAL_HOURS')?.value ?? '0'));
  const [check, setCheck] = useState(item('UPDATE_CHECK')?.value !== 'false');
  const [auto, setAuto] = useState({ auto: false, hour: 4 });
  const [autoWas, setAutoWas] = useState(null);
  const [proxy, setProxy] = useState(String(item('TRUST_PROXY')?.value ?? ''));
  const [secure, setSecure] = useState(item('SECURE_COOKIE')?.value === 'true');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [started, setStarted] = useState(null);

  useEffect(() => {
    api.containerSettings().then((i) => {
      setInfo(i);
      if (i.available) setForm(containerForm(i.config, i.detected));
    }, () => setInfo({ available: false, reason: 'Captain couldn’t read its container settings.' }));
    api.updateStatus().then((s) => {
      const a = { auto: Boolean(s.settings?.auto), hour: s.settings?.hour ?? 4 };
      setAuto(a);
      setAutoWas(a);
    }, () => {});
  }, []);

  const finish = async (done = true) => {
    setBusy(true);
    setError('');
    try {
      if (done) {
        const changes = {};
        if (scan !== String(item('SCAN_INTERVAL_HOURS')?.value ?? '0')) changes.SCAN_INTERVAL_HOURS = Number(scan);
        if (check !== (item('UPDATE_CHECK')?.value !== 'false')) changes.UPDATE_CHECK = check;
        if (proxy.trim() !== String(item('TRUST_PROXY')?.value ?? '')) changes.TRUST_PROXY = proxy.trim();
        if (data.https && secure !== (item('SECURE_COOKIE')?.value === 'true')) changes.SECURE_COOKIE = secure;
        if (Object.keys(changes).length) await api.saveSettings(changes);
        if (autoWas && (auto.auto !== autoWas.auto || (auto.auto && auto.hour !== autoWas.hour))) await api.updateSettings(auto);
      }
      await api.setOnboarding(true);
      if (done && info?.available && form && containerDirty(form, info.config, info.detected)) {
        setReview(containerBody(form));
        setBusy(false);
        return;
      }
      onClose(true);
    } catch (e) {
      setError(e.message);
    }
    setBusy(false);
  };

  const key = STEPS[step][0];
  const containerChanged = info?.available && form && containerDirty(form, info.config, info.detected);
  return (
    <div className="modal-back">
      <div className="modal wide onboard" role="dialog" aria-modal="true" aria-label="Set up Captain" ref={ref}>
        <div className="modal-head">
          <h2>Set up Captain</h2>
          <button className="ghost" onClick={() => finish(false)} disabled={busy || Boolean(started)}>Skip setup</button>
        </div>
        <ol className="onboard-steps" aria-label="Steps">
          {STEPS.map(([k, label], i) => (
            <li key={k} className={i === step ? 'on' : i < step ? 'done' : ''} aria-current={i === step ? 'step' : undefined}>
              <button className="link-btn" disabled={Boolean(started)} onClick={() => setStep(i)}>{i + 1}. {label}</button>
            </li>
          ))}
        </ol>
        <div className="modal-body">
          {key === 'password' && (
            <>
              {!pwDone && <p>Captain signs in with <code>ADMIN_PASSWORD</code> from its <code>.env</code>. Pick your own here; that one stops working.</p>}
              {data.demo ? <p className="muted small">The demo keeps its password.</p>
                : pwDone ? <p className="ok-text">Your password is set. Change it any time on the Settings page.</p>
                  : <PasswordForm submitLabel="Set password" onDone={() => setPwDone(true)} />}
            </>
          )}
          {key === 'projects' && (
            <>
              <p>Which compose projects should Captain manage? Their folders are mounted into Captain so it can rebuild, update and edit them.</p>
              {!info && <p className="muted small">Loading…</p>}
              {info && !info.available && <p className="small">{info.reason}</p>}
              {info?.available && form && <ContainerFields info={info} form={form} setForm={setForm} only={['projects', 'stacks']} />}
            </>
          )}
          {key === 'scanning' && (
            <div className="cfg-fields">
              <label className="cfg-field">
                <span>Scan every image for vulnerabilities</span>
                <select value={scan} onChange={(e) => setScan(e.target.value)}>
                  {SCAN_CHOICES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                  {!SCAN_CHOICES.some(([v]) => v === scan) && <option value={scan}>Every {scan} hours</option>}
                </select>
              </label>
              <label className="cfg-check">
                <input type="checkbox" checked={check} onChange={(e) => setCheck(e.target.checked)} />
                Tell me when a new Captain version is out <span className="muted small">(asks GitHub about twice a day)</span>
              </label>
              <label className="cfg-check">
                <input type="checkbox" checked={auto.auto} onChange={(e) => setAuto((a) => ({ ...a, auto: e.target.checked }))} />
                Update Captain by itself, daily at
                <select value={auto.hour} onChange={(e) => setAuto((a) => ({ ...a, hour: Number(e.target.value) }))} disabled={!auto.auto} aria-label="Hour">
                  {HOURS.map((h) => <option key={h} value={h}>{String(h).padStart(2, '0')}:00</option>)}
                </select>
                <span className="muted small">server time; it goes back if the new version isn’t healthy</span>
              </label>
              <p className="muted small">Your own projects are never updated by themselves: Captain shows what’s new, you decide.</p>
            </div>
          )}
          {key === 'access' && (
            <>
              {info?.available && form && <ContainerFields info={info} form={form} setForm={setForm} only={['address']} />}
              <div className="cfg-fields">
                <label className="cfg-field">
                  <span>Reverse proxy in front of Captain <span className="muted small">1 for one proxy, or its address; empty: none</span></span>
                  <input value={proxy} onChange={(e) => setProxy(e.target.value)} placeholder="empty" />
                </label>
                {data.https ? (
                  <label className="cfg-check">
                    <input type="checkbox" checked={secure} onChange={(e) => setSecure(e.target.checked)} />
                    Captain is served over HTTPS: send the sign-in cookie only over HTTPS
                  </label>
                ) : <p className="muted small">This page was opened over plain HTTP. If Captain is reachable from other machines, put it behind a reverse proxy with HTTPS; the HTTPS cookie setting can be turned on from there.</p>}
              </div>
            </>
          )}
          {key === 'review' && (
            <ul className="onboard-summary">
              <li>Password: {data.demo ? 'the demo’s' : pwDone ? 'your own' : <span className="warn-text">still the one from .env</span>}</li>
              <li>Scans: {SCAN_CHOICES.find(([v]) => v === scan)?.[1] || `every ${scan} hours`}</li>
              <li>Captain updates: {check ? 'checked' : 'not checked'}{auto.auto ? `, installed daily at ${String(auto.hour).padStart(2, '0')}:00` : ', installed when you press Update'}</li>
              <li>Proxy: {proxy.trim() || 'none'}{data.https && secure ? ', HTTPS-only cookie' : ''}</li>
              <li>Captain’s container: {containerChanged ? <b>changes: you review them next, then Captain restarts</b> : 'unchanged'}</li>
            </ul>
          )}
          {started && <FollowRestart started={started} onDone={() => onClose(true)} />}
          {error && <p className="banner" role="alert">{error}</p>}
        </div>
        <div className="modal-foot">
          <span className="muted small">Everything here can be changed later on the Settings page.</span>
          <div className="confirm-actions">
            <button className="ghost" disabled={step === 0 || busy || Boolean(started)} onClick={() => setStep((s) => s - 1)}>Back</button>
            {step < STEPS.length - 1
              ? <button onClick={() => setStep((s) => s + 1)} disabled={busy}>Next</button>
              : <button onClick={() => finish(true)} disabled={busy || Boolean(started)}>{busy ? 'Saving…' : containerChanged ? 'Save and review restart…' : 'Finish'}</button>}
          </div>
        </div>
      </div>
      {review && (
        <ReviewContainer body={review} demo={data.demo} onClose={() => { setReview(null); onClose(true); }}
          onStarted={(r, p) => { setReview(null); setStarted({ ...r, to: p.to, demo: data.demo, prevAt: info.lastResult?.at || 0 }); }} />
      )}
    </div>
  );
}
