/** Optional webhook notifications for failed actions and automatic rollbacks. */
export function createNotifier({ url = null, fetchImpl = fetch, timeoutMs = 5000 } = {}) {
  return async (event) => {
    // Without a fixed URL it is read on use, so a change on the Settings page applies at once.
    const target = url ?? process.env.NOTIFY_WEBHOOK_URL;
    if (!target) return false;
    try {
      const res = await fetchImpl(target, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...event, at: event.at || Date.now() }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res?.ok) {
        console.error(`[notify] webhook answered ${res?.status ?? 'error'}`);
        return false;
      }
      return true;
    } catch (e) {
      console.error(`[notify] webhook failed: ${e.message}`);
      return false;
    }
  };
}
