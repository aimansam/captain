#!/bin/sh
# Delete old untagged versions of Captain's image from GitHub's container registry. The release
# workflow runs it after each build; the daily rebuild otherwise leaves one untagged image a day.
#
#   GH_TOKEN=... sh scripts/ghcr-cleanup.sh aimansam/captain [--dry-run]
#
# Keeps every tagged version, every version newer than KEEP_DAYS (default 14), and every platform
# and attestation manifest those reference. In a multi-arch image only the index is tagged, so
# deleting untagged versions without that check would break the tagged images. If a kept version
# can't be read, it stops without deleting anything.
set -eu

repo="${1:?usage: ghcr-cleanup.sh OWNER/NAME [--dry-run]}"
dry="${2:-}"
owner="${repo%/*}"
name="${repo#*/}"
keep_days="${KEEP_DAYS:-14}"

if [ "$(gh api "/users/$owner" --jq .type)" = Organization ]; then
  base="/orgs/$owner/packages/container/$name"
else
  base="/users/$owner/packages/container/$name"
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

gh api --paginate "$base/versions?per_page=100" \
  --jq '.[] | [.id, .name, .created_at, (.metadata.container.tags | join(","))] | @tsv' > "$tmp/versions"
cutoff=$(date -u -d "-$keep_days days" +%Y-%m-%dT%H:%M:%SZ)

# Kept outright: tagged, or newer than the cutoff.
awk -F '\t' -v c="$cutoff" '$4 != "" || $3 >= c { print $2 }' "$tmp/versions" > "$tmp/keep"

# Also kept: whatever those point to.
cp "$tmp/keep" "$tmp/protected"
while read -r digest; do
  raw=$(docker buildx imagetools inspect --raw "ghcr.io/$repo@$digest") \
    || { echo "Can't read ghcr.io/$repo@$digest; deleting nothing." >&2; exit 1; }
  printf '%s\n' "$raw" | jq -r '.manifests[]?.digest' >> "$tmp/protected"
done < "$tmp/keep"

count=0
tab=$(printf '\t')
while IFS="$tab" read -r id digest created tags; do
  [ -z "$tags" ] || continue
  grep -qxF "$digest" "$tmp/protected" && continue
  if [ "$dry" = --dry-run ]; then
    echo "would delete $digest (created $created)"
  else
    gh api -X DELETE "$base/versions/$id" > /dev/null
    echo "deleted $digest (created $created)"
  fi
  count=$((count + 1))
done < "$tmp/versions"

total=$(wc -l < "$tmp/versions" | tr -d ' ')
if [ "$dry" = --dry-run ]; then
  echo "$count of $total versions would be deleted (keeping tagged, newer than $keep_days days, and what they reference)."
else
  echo "Deleted $count of $total versions (kept tagged, newer than $keep_days days, and what they reference)."
fi
