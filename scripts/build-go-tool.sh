#!/bin/sh
# Build a Go tool for Captain's image (Trivy, copa) from a pinned release commit, with the Go
# toolchain of the build stage and the newest stable golang.org/x modules, so their security fixes
# reach the image without waiting for the tool's next release. Used by the Dockerfile.
#
#   build-go-tool.sh REPO_URL TAG COMMIT PACKAGE OUTPUT [LDFLAGS]
#
# The clone must resolve to COMMIT. A golang.org/x module that can't be upgraded (for example
# because its newest version needs a newer Go) keeps the version the tool pins. UPGRADES can list
# more modules to raise, as space-separated module@version: those must succeed.
set -eu

url="$1"
tag="$2"
commit="$3"
pkg="$4"
out="$5"
ldflags="${6:-}"

src=$(mktemp -d)
git clone --quiet --depth 1 --branch "$tag" "$url" "$src"
cd "$src"
actual=$(git rev-parse HEAD)
if [ "$actual" != "$commit" ]; then
  echo "$url $tag is commit $actual, expected $commit" >&2
  exit 1
fi

# These keep their APIs compatible across versions and carry most Go security fixes. x/exp and
# x/tools are left alone: they make no such promise.
for m in net crypto sys text oauth2 sync term time; do
  path="golang.org/x/$m"
  before=$(go list -m -f '{{.Version}}' "$path" 2>/dev/null) || continue
  cp go.mod go.mod.keep
  cp go.sum go.sum.keep
  if go get "$path@latest" > /dev/null 2>&1; then
    after=$(go list -m -f '{{.Version}}' "$path")
    [ "$before" = "$after" ] || echo "$path $before -> $after"
  else
    echo "$path stays at $before (the newest version can't be used here)" >&2
    mv go.mod.keep go.mod
    mv go.sum.keep go.sum
  fi
  rm -f go.mod.keep go.sum.keep
done

for spec in ${UPGRADES:-}; do
  go get "$spec"
  echo "${spec%@*} -> ${spec#*@} (from UPGRADES)"
done

go build -trimpath -ldflags "-s -w $ldflags" -o "$out" "$pkg"
echo "built $out from $url $tag with $(go env GOVERSION)"
