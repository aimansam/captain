/** Optional webhook notifications for failed actions and automatic rollbacks. */
export function createNotifier({ url = process.env.NOTIFY_WEBHOOK_URL, fetchImpl = fetch, timeoutMs = 5000 } = {}) {
  return async (event) => {
    if (!url) return false;
    try {
      const res = await fetchImpl(url, {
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
