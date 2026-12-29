// Read-only mode at the one place every request to Docker goes through. The API refuses changes on
// its own (app.js); this also covers what Captain does by itself: at startup, on timers, and helper
// containers behind a page that only looks.

const READS = new Set(['GET', 'HEAD']);

/**
 * Makes a dockerode client refuse everything but reads while `readOnly()` is true: a call that
 * would create, start, tag or remove something fails with status 403 and never reaches Docker.
 */
export function withReadOnlyGuard(docker, readOnly = () => process.env.READ_ONLY === 'true') {
  const { modem } = docker;
  const dial = modem.dial.bind(modem);
  modem.dial = (options, callback) => {
    if (!readOnly() || READS.has(String(options?.method).toUpperCase())) return dial(options, callback);
    const message = 'Captain is in read-only mode';
    return callback(Object.assign(new Error(message), { status: 403, statusCode: 403, reason: message, json: { message } }));
  };
  return docker;
}
