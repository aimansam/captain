import { validRef } from '../security/scanner.js';
import { patchedRef } from './patch.js';

// Split an image reference into the repo and tag Docker's tagging API needs; null for a digest.
export const tagParts = (ref) => {
  if (!validRef(ref) || ref.includes('@')) return null;
  const slash = ref.lastIndexOf('/');
  const colon = ref.lastIndexOf(':');
  if (colon <= slash) return { repo: ref, tag: 'latest' };
  return { repo: ref.slice(0, colon), tag: ref.slice(colon + 1) };
};

// Docker lists an implicit latest tag as repo:latest, while a container's image may be just repo.
// Normalize so tag comparisons and recorded patch tags match Docker's RepoTags.
export const canonicalRef = (ref) => {
  const parts = tagParts(ref);
  return parts ? `${parts.repo}:${parts.tag}` : ref;
};

// Matches the tag the web UI builds for the one patched copy: <name>:<tag>-patched (same tag as
// copa's system patch). Patching again replaces/updates this single patched version.
export const patchedRefFor = patchedRef;

// Keep the image a switch replaced tagged as <tag>-original, so it doesn't show up as a dangling
// image while it is still needed for Revert. Cleanup hides these IDs while the switch is active.
export const backupRef = (ref) => {
  const parts = tagParts(ref);
  if (!parts) return null;
  return `${parts.repo}:${parts.tag.slice(0, 119)}-original`;
};

// A tag in Captain's backup form, <tag>-original. Never an image's name to patch, check or switch,
// even once the switch that made it is forgotten: treating one as the name made each new patch
// back it up again (app:1-original-original-...). A tag of your own can't end in -original.
export const isBackupTag = (ref) => Boolean(tagParts(ref)?.tag.endsWith('-original'));
