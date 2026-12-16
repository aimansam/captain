/** Parse optional environment mapping for compose projects: `prod:shop,api;staging:dev-shop`. */
export function parseEnvironments(spec = process.env.CAPTAIN_ENVIRONMENTS || '') {
  const map = new Map();
  for (const part of String(spec).split(';')) {
    const idx = part.indexOf(':');
    if (idx <= 0) continue;
    const env = part.slice(0, idx).trim();
    if (!/^[a-z0-9][a-z0-9_-]{0,30}$/i.test(env)) continue;
    for (const project of part.slice(idx + 1).split(',')) {
      const name = project.trim();
      if (/^[a-z0-9][a-z0-9_-]*$/i.test(name)) map.set(name, env.toLowerCase());
    }
  }
  return map;
}

export function environmentOf(project, spec = process.env.CAPTAIN_ENVIRONMENTS || '') {
  return parseEnvironments(spec).get(project) || null;
}
