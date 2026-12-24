#!/bin/sh
# Scan a Captain image for vulnerabilities with the Trivy it bundles, as CI and the release do.
#
#   sh scripts/scan-image.sh captain:ci
#
# Lists every high and critical finding, then fails if any of them has a fix and sits in Captain's
# own layers (Alpine packages and Node packages). Findings in the bundled trivy and copa binaries
# are listed but don't fail: only a newer Trivy or copa release fixes those, so update their pins
# in the Dockerfile when one is out.
set -eu

image="${1:?usage: scan-image.sh IMAGE}"
cache="${TRIVY_CACHE_DIR:-${HOME:-/tmp}/.cache/captain-trivy}"
mkdir -p "$cache"

trivy() {
  docker run --rm --entrypoint trivy \
    -v /var/run/docker.sock:/var/run/docker.sock -v "$cache:/cache" "$image" \
    image --cache-dir /cache --scanners vuln --severity HIGH,CRITICAL --quiet "$@" "$image"
}

echo "== High and critical findings in $image"
trivy --format table --table-mode detailed

echo "== Fixable ones in Captain's own layers (these fail the check)"
trivy --skip-db-update --ignore-unfixed \
  --skip-files /usr/local/bin/trivy --skip-files /usr/local/bin/copa \
  --format table --table-mode detailed --exit-code 1
echo "None."
