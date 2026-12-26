const COMMAND_LINE = /^\$ |^\[exited with code \d+\]$/;

function meaningfulLines(raw) {
  return String(raw || '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !COMMAND_LINE.test(l));
}

export function lastMeaningfulLine(raw) {
  const lines = meaningfulLines(raw);
  const hit = [...lines].reverse().find((l) =>
    /level=(error|fatal)|failed to solve|^Error:|no space left|no such|denied|not permitted|timeout|timed out|\bconflict\b|unable to delete|already in use|not found|dependency failed to start|is unhealthy/i.test(l));
  const line = hit || lines[lines.length - 1] || '';
  return line
    .replace(/^time="[^"]*"\s+/, '')
    .replace(/^level=(error|fatal)\s+msg=/, '')
    .replace(/^"|"$/g, '')
    .slice(0, 240);
}

/** Turn a raw command/Docker/job error into a short, actionable reason. */
export function explainReason(raw, { fallback = '' } = {}) {
  const text = String(raw || '');
  const line = lastMeaningfulLine(text);
  if (/no space left on device|enospc/i.test(text) || /no space left on device|enospc/i.test(line)) {
    return 'Docker storage is full (no space left on device). Free space from Cleanup (unused images/build cache), then retry.';
  }
  if (/address already in use|port is already allocated|bind for .* failed/i.test(text)) {
    return `Port conflict${line ? ` (${line})` : ''}. Stop or change the service using that port, then retry.`;
  }
  if (/container is running/i.test(text)) {
    return 'The container is still running. Stop it first, then retry.';
  }
  if (/image is being used|unable to delete.*image|image .* is in use|conflict: unable to delete/i.test(text)) {
    return 'The image is still used by a container. Stop or remove that container first, then retry.';
  }
  if (/volume is in use|volume .* is in use|volume is being used/i.test(text)) {
    return 'The volume is still used by a container. Remove the container first, then retry.';
  }
  if (/network .* (has active endpoints|is in use)|network .* is being used/i.test(text)) {
    return 'The network still has containers attached. Remove them first, then retry.';
  }
  if (/permission denied|operation not permitted|EACCES/i.test(text) || /permission denied|operation not permitted|EACCES/i.test(line)) {
    return `Permission denied${line ? ` (${line})` : ''}. Check file/mount ownership and the container user, then retry.`;
  }
  if (/pull access denied|unauthorized|authentication required|manifest unknown|repository does not exist/i.test(text)) {
    return `Image could not be pulled${line ? ` (${line})` : ''}. Check the image tag and registry login, then retry.`;
  }
  if (/temporary failure in name resolution|no such host|i\/o timeout|dial tcp|connection refused|network is unreachable/i.test(text)) {
    return `Network or registry unreachable${line ? ` (${line})` : ''}. Check DNS/connectivity and retry.`;
  }
  if (/deadline exceeded|context canceled|timed out|timeout/i.test(text)) {
    return `The operation timed out${line ? ` (${line})` : ''}. Check the log and retry.`;
  }
  // Compose started a service whose depends_on (condition: service_healthy) never got healthy.
  const unhealthy = line.match(/container (\S+) is unhealthy/i)?.[1];
  if (unhealthy) {
    return `${unhealthy} didn't become healthy, so the containers that depend on it weren't started (${line}). Check ${unhealthy}'s logs: often a changed image or setting it can't start with.`;
  }
  if (/no such file or directory|ENOENT|compose file .* not found/i.test(text) || /no such file or directory|ENOENT/i.test(line)) {
    // Compose names the path it couldn't find, e.g. "resolve : lstat /srv/app/apps: no such file".
    const missing = `${line}\n${text}`.match(/(?:lstat|stat|open|resolve)\s+(\/[^:\n]+):\s*no such file or directory/i)?.[1];
    if (missing) {
      return `A required file or path is missing: Captain can't see ${missing}. If it's on the host, mount it, or a folder above it, in Captain at the same path (a build context outside the project's folder needs a mount of its own), then retry.`;
    }
    return `A required file or path is missing${line ? ` (${line})` : ''}. Mount the compose project read-only at the same path and retry.`;
  }
  return line || fallback;
}

export function explainFailure(raw, { action = 'Action', fallback = 'Check the output above.' } = {}) {
  const reason = explainReason(raw, { fallback: '' });
  return reason ? `${action} failed: ${reason}` : `${action} failed. ${fallback}`;
}
