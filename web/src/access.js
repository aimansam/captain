// What the signed-in person may do, so the pages offer only that. The server decides
// (server/src/http/roles.js); this follows its rules.

/** What each role is for, in the words the Users tab uses. */
export const ROLES = [
  { key: 'viewer', label: 'Viewer', does: 'Looks at everything except compose files and settings. Changes nothing.' },
  { key: 'operator', label: 'Operator', does: 'Also starts, stops and rebuilds containers, scans, patches and cleans up.' },
  { key: 'admin', label: 'Admin', does: 'Everything: compose files, settings, users and updating Captain too.' },
];

/**
 * admin: compose files, settings, restoring and updating Captain (readOnly still stops changes there)
 * act:   start, stop, rebuild, patch, clean up
 * scan:  scan, check for updates, mark as reviewed; these change nothing, so read-only mode allows them
 * blocked: why an admin's action isn't available, or undefined when it is
 */
export function accessOf({ role = null, readOnly = false } = {}) {
  const admin = role === 'admin';
  const operator = admin || role === 'operator';
  return {
    role, readOnly, admin,
    act: operator && !readOnly,
    scan: operator,
    blocked: readOnly ? 'Captain is read-only' : admin ? undefined : 'Only an admin can do this',
  };
}
