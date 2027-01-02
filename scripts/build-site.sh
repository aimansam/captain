#!/bin/sh
# Builds the website (https://captain.aimansam.my/) into _site, as .github/workflows/docs.yml
# publishes it: the landing page from landing/ at the root, the docs from docs/ (built by Zensical,
# see mkdocs.yml) under /docs/, and a redirect at each address the docs had before they moved
# there (/install/ -> /docs/install/), so old links keep working. The landing page's CSS is built by
# Tailwind and daisyUI (landing/package.json) and its images are made from the screenshots in docs/;
# nothing of Node is published.
#
#   pip install -r .github/docs/requirements.txt && npm ci --ignore-scripts --prefix landing
#   sh scripts/build-site.sh            then e.g.  python3 -m http.server -d _site
#   ZENSICAL=/path/to/zensical PYTHON=/path/to/python3 sh scripts/build-site.sh
set -eu
cd "$(dirname "$0")/.."
out=_site
tailwind=landing/node_modules/.bin/tailwindcss
[ -x "$tailwind" ] || { echo "first run: npm ci --ignore-scripts --prefix landing" >&2; exit 1; }

${ZENSICAL:-zensical} build --strict --clean -f mkdocs.yml
rm -rf "$out"
mkdir -p "$out"
cp landing/index.html landing/robots.txt "$out/"
"$tailwind" -i landing/site.css -o "$out/site.css" --minify
"${PYTHON:-python3}" -I scripts/site-font.py landing/index.html "$out/fonts"
# Every img/<name>-<width>.webp the page names.
# shellcheck disable=SC2046 # one argument per name
"${PYTHON:-python3}" -I scripts/site-images.py docs "$out/img" \
  $(grep -o 'img/[a-z-]*-1280\.webp' landing/index.html | sed 's|img/||; s|-1280\.webp||' | sort -u)
mv site "$out/docs"
# GitHub Pages serves /404.html for any missing page: the docs' one, whose links are absolute.
cp "$out/docs/404.html" "$out/404.html"

for page in "$out"/docs/*/index.html; do
  name=$(basename "$(dirname "$page")")
  case $name in assets | search | templates) continue ;; esac
  [ ! -e "$out/$name" ] || { echo "a landing page path is also a docs page: $name" >&2; exit 1; }
  mkdir -p "$out/$name"
  cat >"$out/$name/index.html" <<HTML
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Moved to /docs/$name/</title>
<link rel="canonical" href="https://captain.aimansam.my/docs/$name/">
<meta http-equiv="refresh" content="0; url=/docs/$name/">
<meta name="robots" content="noindex">
</head>
<body><p>This page moved to <a href="/docs/$name/">/docs/$name/</a>.</p>
<script>location.replace('/docs/$name/' + location.hash);</script></body>
</html>
HTML
done
echo "built $out"
