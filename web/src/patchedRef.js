// One patched tag per image, shared with copa: ghcr.io/...:latest -> ...:latest-patched
export function patchedTag(tag = 'latest') {
  return tag.endsWith('-patched') ? tag : `${String(tag).slice(0, 120)}-patched`;
}

export function appPatchedRef(ref) {
  const at = ref.indexOf('@');
  const base = at >= 0 ? ref.slice(0, at) : ref;
  const slash = base.lastIndexOf('/');
  const colon = base.lastIndexOf(':');
  const name = colon > slash ? base.slice(0, colon) : base;
  const tag = colon > slash ? base.slice(colon + 1) : 'latest';
  return `${name}:${patchedTag(tag)}`;
}
