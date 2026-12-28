// Pure helpers for the Settings page and the setup wizard.

// The Settings page's tabs and the server's setting groups each shows (see SETTINGS_PAGES in
// router.js). A group no tab names shows on General, so a new one is never hidden.
export const SETTINGS_TABS = [
  { key: 'general', label: 'General', groups: ['scanning', 'updates', 'activity'] },
  { key: 'patching', label: 'Patching', groups: ['patching'] },
  { key: 'access', label: 'Access', groups: ['access', 'tokens'] },
  { key: 'users', label: 'Users', groups: [] },
  { key: 'notifications', label: 'Notifications', groups: ['notifications'] },
  { key: 'container', label: 'Container', groups: [] },
];

/** The tab a setting group is on. */
export function tabOfGroup(group) {
  return SETTINGS_TABS.find((t) => t.groups.includes(group))?.key || 'general';
}

/** The groups (from groupItems) one tab shows, in the server's order. */
export const groupsOnTab = (groups, tab) => groups.filter((g) => tabOfGroup(g.key) === tab);

/** The tabs with unsaved changes, from draftChanges' result. */
export function dirtyTabs(items = [], changes = {}) {
  return new Set(items.filter((i) => i.key in changes).map((i) => tabOfGroup(i.group)));
}

/** Items in their groups, in the server's order, empty groups left out. */
export function groupItems(items = [], groups = []) {
  return groups
    .map((g) => ({ ...g, items: items.filter((i) => i.group === g.key) }))
    .filter((g) => g.items.length);
}

/** The value a field starts from: secrets start empty (they're never sent back). */
export const fieldValue = (item) => (item.type === 'secret' ? '' : item.type === 'bool' ? item.value === 'true' : String(item.value ?? ''));

/**
 * The changes to save from the edited fields: { KEY: value } for what differs from the saved
 * value. A secret field counts only once something was typed in it (or it was cleared on purpose).
 */
export function draftChanges(items = [], draft = {}) {
  const out = {};
  for (const item of items) {
    if (!(item.key in draft)) continue;
    const v = draft[item.key];
    if (item.type === 'secret') {
      if (v === null) out[item.key] = '';
      else if (typeof v === 'string' && v.trim()) out[item.key] = v.trim();
    } else if (item.type === 'bool') {
      if (Boolean(v) !== (item.value === 'true')) out[item.key] = Boolean(v);
    } else if (String(v).trim() !== String(item.value ?? '')) out[item.key] = String(v).trim();
  }
  return out;
}

/** Where a value comes from, for its badge. */
export function sourceLabel(item) {
  if (item.source === 'captain') return { text: 'set here', tone: 'on' };
  if (item.source === 'env') return { text: '.env', tone: '' };
  return { text: 'default', tone: 'muted' };
}

/**
 * Whether a setting is on whatever its saved value says: with Captain's own HTTPS the sign-in cookie
 * is always sent over HTTPS only (`tls` from /api/settings).
 */
export const alwaysOn = (item, tls) => item?.key === 'SECURE_COOKIE' && Boolean(tls?.on);

/** A random API token (letters, digits, - and _), made in the browser. */
export function randomToken(bytes = 24, rand = (a) => crypto.getRandomValues(a)) {
  const a = rand(new Uint8Array(bytes));
  let s = '';
  for (const b of a) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** The address to open Captain at after a change, from the page's own host. https, when given, picks the scheme. */
export function addressFor({ protocol = 'http:', hostname = 'localhost', bind = '', port = 8787, https = null } = {}) {
  const host = !bind || bind === '0.0.0.0' || bind === '::' ? hostname
    : bind.startsWith('127.') || bind === '::1' ? 'localhost'
      : bind.includes(':') ? `[${bind}]` : bind;
  const scheme = https == null ? protocol : https ? 'https:' : 'http:';
  return `${scheme}//${host}:${port}`;
}

/** Bind values the form offers by name. */
export const BIND_CHOICES = [
  ['', 'Every address of this host'],
  ['127.0.0.1', 'Only this host (behind a reverse proxy, or over SSH)'],
  ['custom', 'One address…'],
];
export const bindChoice = (bind) => (bind === '' || bind === '127.0.0.1' ? bind : 'custom');

/** Which projects are mounted, in words. */
export function stacksSummary(stacks, detected = []) {
  if (stacks === 'auto') return `every compose project found (${detected.length})`;
  if (stacks === 'none' || !stacks?.length) return 'none';
  return `${stacks.length} chosen ${stacks.length === 1 ? 'folder' : 'folders'}`;
}

/** The wanted container settings from the form, as the server takes them. */
export function containerBody(form) {
  return {
    port: Number(form.port),
    bind: form.bindChoice === 'custom' ? form.bindCustom.trim() : form.bindChoice,
    stacks: form.stacksMode === 'auto' ? 'auto' : form.stacksMode === 'none' ? 'none' : form.chosen,
    composeRoot: form.composeRoot.trim(),
    composeEdit: form.composeEdit,
    https: form.https,
  };
}

/** The form for the current container settings. */
export function containerForm(config, detected = []) {
  const list = Array.isArray(config.stacks) ? config.stacks : [];
  return {
    port: String(config.port),
    bindChoice: bindChoice(config.bind),
    bindCustom: bindChoice(config.bind) === 'custom' ? config.bind : '',
    stacksMode: config.stacks === 'auto' ? 'auto' : config.stacks === 'none' ? 'none' : 'chosen',
    chosen: list.length ? list : [...detected],
    composeRoot: config.composeRoot || '',
    composeEdit: Boolean(config.composeEdit),
    https: Boolean(config.https),
  };
}

/** Whether the form differs from the current settings. */
export function containerDirty(form, config, detected = []) {
  return JSON.stringify(containerBody(form)) !== JSON.stringify(containerBody(containerForm(config, detected)));
}

/** "2m 05s" for the confirm countdown. */
export const countdown = (s) => `${Math.floor(Math.max(0, s) / 60)}m ${String(Math.max(0, s) % 60).padStart(2, '0')}s`;

/** The names an HTTPS certificate is made for ({ dns, ips } from the server), as one list. */
export const certificateNames = (names) => [...(names?.dns || []), ...(names?.ips || [])];

/** Whether a certificate made for these names is good for this host name (one *. level). */
export function coversHost(names = [], host = '') {
  const h = String(host).replace(/^\[|\]$/g, '').toLowerCase();
  return names.some((n) => {
    const name = n.toLowerCase();
    if (name === h) return true;
    return name.startsWith('*.') && h.endsWith(name.slice(1)) && !h.slice(0, -name.length + 1).includes('.');
  });
}

/** How to trust Captain's certificate (captain-ca.crt), by system. */
export const TRUST_STEPS = [
  ['Windows', [
    'Open captain-ca.crt and press Install Certificate.',
    'Pick Current User, then “Place all certificates in the following store” and Trusted Root Certification Authorities.',
    'Restart the browser. Firefox keeps its own list: Settings → Privacy & Security → View Certificates → Authorities → Import, and tick “Trust this CA to identify websites”.',
  ]],
  ['macOS', [
    'Open captain-ca.crt: Keychain Access adds it to the login keychain.',
    'Double-click it there, open Trust and set “When using this certificate” to Always Trust.',
    'Restart the browser. Firefox: import it under Settings → Privacy & Security → View Certificates → Authorities.',
  ]],
  ['Linux', [
    'Debian and Ubuntu: sudo cp captain-ca.crt /usr/local/share/ca-certificates/ && sudo update-ca-certificates',
    'Fedora and Arch: sudo trust anchor --store captain-ca.crt',
    'Chrome and Firefox keep their own list: import it under their certificate settings, as an authority.',
  ]],
  ['iPhone and iPad', [
    'Open this page in Safari, download the certificate and allow the profile.',
    'Settings → General → VPN & Device Management: install the Captain profile.',
    'Settings → General → About → Certificate Trust Settings: turn on full trust for it.',
  ]],
  ['Android', [
    'Download the certificate.',
    'Settings → Security (or Security & privacy) → More → Encryption & credentials → Install a certificate → CA certificate, and pick captain-ca.crt.',
    'The names of these menus differ from phone to phone: search Settings for “CA certificate”.',
  ]],
];
