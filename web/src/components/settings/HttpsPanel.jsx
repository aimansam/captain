import { Fragment } from 'react';
import Section from '../layout/Section.jsx';
import { certificateNames, coversHost, TRUST_STEPS } from '../../settings.js';

/** How Captain is served: its HTTPS certificate, the download to trust it, and how to trust it. */
export default function HttpsPanel({ tls = { on: false }, https = false }) {
  const names = certificateNames(tls.names);
  return (
    <Section title="HTTPS" className="set-sec"
      hint={tls.on ? (tls.own ? 'On, with your own certificate.' : 'On, with Captain’s own certificate.') : https ? 'Served over HTTPS by a proxy.' : 'Off.'}>
      {!tls.on && (
        <p>
          {https
            ? 'This page reaches Captain over HTTPS through a reverse proxy or tunnel, which holds the certificate.'
            : 'Captain is served over plain http, so the password and the session go over the network unencrypted.'}
          {' '}To have Captain serve HTTPS itself, turn it on on the Container tab, or run <code>install.sh --https</code>.
        </p>
      )}
      {tls.on && (
        <>
          <dl className="facts">
            <dt>Made for</dt><dd>{names.length ? names.map((n) => <Fragment key={n}><code>{n}</code> </Fragment>) : '—'}</dd>
            {tls.validTo && <><dt>Valid until</dt><dd>{new Date(tls.validTo).toLocaleDateString()}{!tls.own && <span className="muted"> · renewed by itself a month before</span>}</dd></>}
            {tls.fingerprint && <><dt>Fingerprint</dt><dd><code className="fingerprint">{tls.fingerprint}</code> <span className="muted">SHA-256</span></dd></>}
          </dl>
          {tls.download && (
            <>
              <div className="group-head"><h3>Trust it on this device</h3></div>
              <p>
                Browsers don’t know Captain’s certificate, so they warn until this device trusts it. Download it and add it as below; check its
                fingerprint is the one above, which <code>install.sh</code> and <code>docker logs captain</code> show too. It can only vouch for
                private addresses and local names (<code>.lan</code>, <code>.home.arpa</code>, <code>.local</code>…), never for a site on the internet.
              </p>
              <p><a className="btn btn-main" href="/api/https/ca.crt" download="captain-ca.crt">Download the certificate</a></p>
              <div className="trust-steps">
                {TRUST_STEPS.map(([os, steps]) => (
                  <details key={os}>
                    <summary>{os}</summary>
                    <ol className="small">{steps.map((s) => <li key={s}>{s}</li>)}</ol>
                  </details>
                ))}
              </div>
            </>
          )}
          {!coversHost(names, window.location.hostname) && (
            <p className="note small">
              This page is open at <code>{window.location.hostname}</code>, which the certificate isn’t made for. Open Captain at one of the names above, or
              add this one on the host with <code>install.sh --https-host {window.location.hostname}</code>.
            </p>
          )}
        </>
      )}
    </Section>
  );
}
