import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { ContainerFields, FollowRestart, ReviewContainer } from './ContainerPanel.jsx';
import Dialog from '../layout/Dialog.jsx';
import Switch from '../layout/Switch.jsx';
import Field from './Field.jsx';
import { HOURS } from '../../selfUpdate.js';
import { alwaysOn, containerBody, containerDirty, containerForm } from '../../settings.js';

const STEPS = [
  ['projects', 'Projects'],
  ['scanning', 'Scans and updates'],
  ['access', 'Access'],
  ['review', 'Finish'],
];
const SCAN_CHOICES = [['0', 'Only new images, and when I press Scan'], ['6', 'Every 6 hours'], ['12', 'Every 12 hours'], ['24', 'Once a day'], ['168', 'Once a week']];

/**
 * The first setup, shown once after the first sign-in of a new install: which projects Captain sees,
 * scans and updates, and how it's reached. Everything can be changed later on the Settings page;
 * Skip marks it done.
 */
export default function Onboarding({ data, onClose }) {
  const [review, setReview] = useState(null);
  const [step, setStep] = useState(0);
  const [info, setInfo] = useState(null);
  const [form, setForm] = useState(null);
  const item = (k) => data.items.find((i) => i.key === k);
  const [scan, setScan] = useState(String(item('SCAN_INTERVAL_HOURS')?.value ?? '24'));
  const [check, setCheck] = useState(item('UPDATE_CHECK')?.value !== 'false');
  const [auto, setAuto] = useState({ auto: false, hour: 4 });
  const [autoWas, setAutoWas] = useState(null);
  const [proxy, setProxy] = useState(String(item('TRUST_PROXY')?.value ?? ''));
  const ownHttps = alwaysOn(item('SECURE_COOKIE'), data.tls);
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
        if (scan !== String(item('SCAN_INTERVAL_HOURS')?.value ?? '24')) changes.SCAN_INTERVAL_HOURS = Number(scan);
        if (check !== (item('UPDATE_CHECK')?.value !== 'false')) changes.UPDATE_CHECK = check;
        if (proxy.trim() !== String(item('TRUST_PROXY')?.value ?? '')) changes.TRUST_PROXY = proxy.trim();
        if (data.https && !ownHttps && secure !== (item('SECURE_COOKIE')?.value === 'true')) changes.SECURE_COOKIE = secure;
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
    <>
      <Dialog label="Set up Captain" wide active={!review} onClose={() => finish(false)} leave={{ label: 'Skip setup', disabled: busy || Boolean(started) }}
        note="Everything here can be changed later on the Settings page."
        head={(
          <ol className="onboard-steps" aria-label="Steps">
            {STEPS.map(([k, label], i) => (
              <li key={k} className={i === step ? 'on' : i < step ? 'done' : ''} aria-current={i === step ? 'step' : undefined}>
                <button disabled={Boolean(started)} onClick={() => setStep(i)}><span className="step-n">{i + 1}</span>{label}</button>
              </li>
            ))}
          </ol>
        )}
        foot={<>
          <button className="btn" disabled={step === 0 || busy || Boolean(started)} onClick={() => setStep((s) => s - 1)}>Back</button>
          {step < STEPS.length - 1
            ? <button className="btn btn-main" onClick={() => setStep((s) => s + 1)} disabled={busy}>Next</button>
            : <button className="btn btn-main" onClick={() => finish(true)} disabled={busy || Boolean(started)}>{busy ? 'Saving…' : containerChanged ? 'Save and review restart…' : 'Finish'}</button>}
        </>}>
        <div className="onboard">
          {key === 'projects' && (
            <>
              <p>Which compose projects should Captain manage?</p>
              {!info && <p className="muted">Loading…</p>}
              {info && !info.available && <p>{info.reason}</p>}
              {info?.available && form && <ContainerFields info={info} form={form} setForm={setForm} only={['projects', 'stacks']} />}
            </>
          )}
          {key === 'scanning' && (
            <>
              <Field id="ob-scan" label="Scan every image for vulnerabilities" help="Finds what was published since the last scan.">
                <select id="ob-scan" value={scan} onChange={(e) => setScan(e.target.value)}>
                  {SCAN_CHOICES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                  {!SCAN_CHOICES.some(([v]) => v === scan) && <option value={scan}>Every {scan} hours</option>}
                </select>
              </Field>
              <Field id="ob-check" label="Tell me when a new Captain version is out" flip help="Asks GitHub about twice a day.">
                <Switch id="ob-check" checked={check} onChange={setCheck} />
              </Field>
              <Field id="ob-auto" label="Update Captain by itself" flip help="Daily, in server time. It goes back if the new version isn’t healthy.">
                <Switch id="ob-auto" checked={auto.auto} onChange={(on) => setAuto((a) => ({ ...a, auto: on }))} />
                {auto.auto && (
                  <select value={auto.hour} onChange={(e) => setAuto((a) => ({ ...a, hour: Number(e.target.value) }))} aria-label="Hour of the daily update">
                    {HOURS.map(([h, label]) => <option key={h} value={h}>{label}</option>)}
                  </select>
                )}
              </Field>
              <p className="set-note">Your own projects are never updated by themselves: Captain shows what’s new, you decide.</p>
            </>
          )}
          {key === 'access' && (
            <>
              {info?.available && form && <ContainerFields info={info} form={form} setForm={setForm} only={['address']} />}
              <Field id="ob-proxy" label="Reverse proxy in front of Captain" help="1 for one proxy, or its address. Empty: none.">
                <input id="ob-proxy" value={proxy} onChange={(e) => setProxy(e.target.value)} placeholder="empty" />
              </Field>
              {ownHttps ? <p className="set-note">Captain serves HTTPS itself, so the sign-in cookie is only sent over HTTPS.</p> : data.https ? (
                <Field id="ob-secure" label="Captain is served over HTTPS" flip help="Sends the sign-in cookie only over HTTPS.">
                  <Switch id="ob-secure" checked={secure} onChange={setSecure} />
                </Field>
              ) : <p className="set-note">This page was opened over plain HTTP. If Captain is reachable from other machines, put it behind a reverse proxy with HTTPS; the HTTPS cookie setting can be turned on from there.</p>}
            </>
          )}
          {key === 'review' && (
            <dl className="facts">
              <dt>Scans</dt><dd>{SCAN_CHOICES.find(([v]) => v === scan)?.[1] || `Every ${scan} hours`}</dd>
              <dt>Captain updates</dt><dd>{check ? 'Checked' : 'Not checked'}{auto.auto ? `, installed daily at ${HOURS[auto.hour][1]}` : ', installed when you press Update'}</dd>
              <dt>Proxy</dt><dd>{proxy.trim() || 'None'}{ownHttps || (data.https && secure) ? ', HTTPS-only cookie' : ''}</dd>
              <dt>Captain’s container</dt><dd>{containerChanged ? <b>Changes: you review them next, then Captain restarts</b> : 'Unchanged'}</dd>
            </dl>
          )}
          {started && <FollowRestart started={started} onDone={() => onClose(true)} />}
          {error && <p className="banner" role="alert">{error}</p>}
        </div>
      </Dialog>
      {review && (
        <ReviewContainer body={review} demo={data.demo} onClose={() => { setReview(null); onClose(true); }}
          onStarted={(r, p) => { setReview(null); setStarted({ ...r, to: p.to, demo: data.demo, prevAt: info.lastResult?.at || 0 }); }} />
      )}
    </>
  );
}
