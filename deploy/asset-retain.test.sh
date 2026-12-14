#!/bin/sh
set -eu
script_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT HUP INT TERM
mkdir -p "$work/a" "$work/b" "$work/volume" "$work/outside"
printf 'old renderer' > "$work/a/quotationPdf-Old12345.js"
printf 'old import' > "$work/a/index.es-Old12345.js"
printf 'font' > "$work/a/inter-latin-ext-wght-normal-DO1Apj_S.woff2"
printf 'new renderer' > "$work/b/quotationPdf-New12345.js"
printf 'new import' > "$work/b/index.es-New12345.js"
printf 'new style' > "$work/b/index-New12345.css"
printf 'not public' > "$work/a/index.html"
printf 'not public' > "$work/a/sw.js"
printf 'secret' > "$work/a/.env"
printf 'reject newline' > "$work/a/$(printf 'escape\nvalid-Hash1234.js')"
printf 'secret' > "$work/outside/private.js"
ln -s "$work/outside/private.js" "$work/a/private-Hash1234.js"
sh "$script_dir/asset-retain.sh" "$work/a" "$work/volume"
test -f "$work/volume/assets/quotationPdf-Old12345.js"
test -f "$work/volume/assets/index.es-Old12345.js"
test -f "$work/volume/assets/inter-latin-ext-wght-normal-DO1Apj_S.woff2"
for name in index.html sw.js .env private-Hash1234.js valid-Hash1234.js; do test ! -e "$work/volume/assets/$name"; done
# A may have been current for months. Retirement starts when B is first installed.
python3 - "$work/volume/assets" <<'PY'
import os,sys,time
for name in os.listdir(sys.argv[1]): os.utime(os.path.join(sys.argv[1],name),(time.time()-864000,)*2)
PY
sh "$script_dir/asset-retain.sh" "$work/b" "$work/volume"
test -f "$work/volume/assets/quotationPdf-Old12345.js"
test -f "$work/volume/assets/quotationPdf-New12345.js"
cmp "$work/a/quotationPdf-Old12345.js" "$work/volume/assets/quotationPdf-Old12345.js"
# Repeated B starts leave retired files' timestamps alone, then expire them.
python3 - "$work/volume/assets/quotationPdf-Old12345.js" <<'PY'
import os,sys,time
os.utime(sys.argv[1],(time.time()-8*86400,)*2)
PY
printf 'leave me' > "$work/volume/assets/non-asset.txt"
sh "$script_dir/asset-retain.sh" "$work/b" "$work/volume"
test ! -e "$work/volume/assets/quotationPdf-Old12345.js"
test -f "$work/volume/assets/quotationPdf-New12345.js"
test -f "$work/volume/assets/index.es-Old12345.js"
test -f "$work/volume/assets/non-asset.txt"
# A malformed state record must never reach outside the assets directory.
printf '../outside\n/absolute\n' >> "$work/volume/.active-assets"
sh "$script_dir/asset-retain.sh" "$work/b" "$work/volume"
test -f "$work/outside/private.js"
# Changed content under an existing name keeps the retained file, says so and carries on.
# Stopping here would keep the web server (and the /api proxy) from starting.
cp "$work/volume/assets/index.es-New12345.js" "$work/kept"
printf 'collision' > "$work/b/index.es-New12345.js"
sh "$script_dir/asset-retain.sh" "$work/b" "$work/volume" 2> "$work/collision.log"
cmp "$work/kept" "$work/volume/assets/index.es-New12345.js"
grep -q 'kept the retained index.es-New12345.js' "$work/collision.log"
grep -Fqx 'index.es-New12345.js' "$work/volume/.active-assets"
# Refuse a symlinked storage path rather than copying or pruning its target.
mkdir "$work/symlink-volume"
ln -s "$work/outside" "$work/symlink-volume/assets"
if sh "$script_dir/asset-retain.sh" "$work/a" "$work/symlink-volume" 2>/dev/null; then
  echo 'FAIL: accepted a symlinked asset directory' >&2
  exit 1
fi
printf 'Asset retention tests passed\n'
