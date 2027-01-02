import { useEffect, useRef, useState } from 'react';
import { api } from '../../api.js';
import Dialog from '../layout/Dialog.jsx';

// With `existingJob`, shows the log of a rebuild that already started.
export default function RebuildModal({ project, onClose, initialPull = false, existingJob = null, title = null }) {
  const [pull, setPull] = useState(initialPull);
  const [jobId, setJobId] = useState(existingJob);
  const [job, setJob] = useState(null);
  const [error, setError] = useState('');
  const term = useRef(null);

  const start = async () => {
    setError('');
    try {
      setJobId((await api.rebuild(project, pull)).jobId);
    } catch (e) {
      setError(e.message);
    }
  };

  useEffect(() => {
    if (!jobId) return undefined;
    let stop = false;
    const tick = async () => {
      try {
        const j = await api.job(jobId);
        if (stop) return;
        setJob(j);
        if (j.status === 'running') setTimeout(tick, 1000);
      } catch (e) {
        if (!stop) setError(e.message);
      }
    };
    tick();
    return () => { stop = true; };
  }, [jobId]);

  useEffect(() => {
    if (term.current) term.current.scrollTop = term.current.scrollHeight;
  }, [job?.output]);


  const running = !job || job.status === 'running';

  return (
    <Dialog label={title || 'Rebuild project'} title={title || `Rebuild “${project}”`} onClose={onClose} note={<>
      {job?.status === 'done' && 'Containers are refreshed when you close this.'}
      {job?.status === 'failed' && (job.errorSummary || `Exit code ${job.exitCode}. See the output above.`)}
      {job?.status === 'interrupted' && 'Captain restarted during the rebuild. Check the project and run it again if needed.'}
    </>} foot={!jobId && <button className="btn btn-main" onClick={start}>Start rebuild</button>}>
      {error && <p className="banner" role="alert">{error}</p>}

      {!jobId && (
        <>
          <p className="muted">
            Runs <code>docker compose up -d --build</code> for this project. Images are rebuilt, and
            containers whose image or settings changed are recreated, which restarts them briefly.
            Volumes are kept.
          </p>
          <label className="opt">
            <input type="checkbox" checked={pull} onChange={() => setPull(!pull)} />
            <span>Pull newer images first<br /><span className="muted small">For services that use a published image instead of a build.</span></span>
          </label>
        </>
      )}

      {jobId && (
        <>
          <div className="status-line">
            {running && <span className="spinner" />}
            <b>
              {!job || job.status === 'running' ? (title ? 'Running…' : 'Rebuilding…')
                : job.status === 'done' ? 'Finished' : job.status === 'interrupted' ? 'Interrupted' : 'Failed'}
            </b>
            {job && job.steps > 1 && <span className="muted small">step {job.step} of {job.steps}</span>}
            {running && <span className="muted small">You can close this; it keeps running.</span>}
          </div>
          {job?.status === 'failed' && job.errorSummary && (
            <p className="banner" role="alert">{job.errorSummary}</p>
          )}
          <pre className="term" ref={term}>{job?.output || 'Starting…'}</pre>
        </>
      )}
    </Dialog>
  );
}
