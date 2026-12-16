/** Prevent overlapping update/rebuild/apply/revert/rollback actions on the same compose project. */
export function createProjectLocks() {
  const held = new Map(); // project -> { kind, token }
  return {
    acquire(projects, kind) {
      const names = [...new Set(projects || [])].filter(Boolean);
      for (const name of names) {
        const current = held.get(name);
        if (current) {
          throw Object.assign(new Error(`Project "${name}" already has a ${current.kind} running; wait for it to finish.`), { status: 409 });
        }
      }
      const token = Symbol(kind);
      for (const name of names) held.set(name, { kind, token });
      return () => {
        for (const name of names) if (held.get(name)?.token === token) held.delete(name);
      };
    },
    locked: (project) => held.get(project)?.kind || null,
  };
}
