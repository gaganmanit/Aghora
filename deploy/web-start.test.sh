#!/bin/sh
# The web server must start even when asset retention fails.
set -eu
script_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT HUP INT TERM
# The image installs the helper as an executable; the checkout may not mark it so.
cp "$script_dir/asset-retain.sh" "$work/asset-retain"
chmod 755 "$work/asset-retain"

setup() {
  rm -rf "$work/case"
  mkdir -p "$work/case/image" "$work/case/volume" "$work/case/run" "$work/case/outside"
  printf 'current app' > "$work/case/image/index-Cur12345.js"
  printf 'current style' > "$work/case/image/index-Cur12345.css"
  ln -s "$work/case/volume/assets" "$work/case/run/assets"
}
# Runs the start helper with a stand-in server that records that it started.
start() {
  AGHORA_IMAGE_ASSETS="$work/case/image" AGHORA_ASSET_VOLUME="$work/case/volume" \
    AGHORA_ASSET_LINK="$work/case/run/assets" AGHORA_ASSET_RETAIN="$1" \
    sh "$script_dir/web-start.sh" sh -c 'printf started > "$1"' server "$work/case/started" \
    2> "$work/case/log"
}
served() { readlink "$work/case/run/assets"; }
fail_test() { printf 'FAIL: %s\n' "$*" >&2; cat "$work/case/log" >&2; exit 1; }

# 1. Normal start: retention installs the build and the server uses the volume.
setup
start "$work/asset-retain"
test "$(cat "$work/case/started")" = started || fail_test 'server did not start'
test "$(served)" = "$work/case/volume/assets" || fail_test 'normal start does not serve the volume'
cmp "$work/case/image/index-Cur12345.js" "$work/case/volume/assets/index-Cur12345.js"

# 2. A symlink in the volume makes retention fail. The server still starts and
#    serves the current build from the image, and the log says so loudly.
setup
ln -s "$work/case/outside" "$work/case/volume/assets"
rm "$work/case/run/assets"
ln -s "$work/case/volume/assets" "$work/case/run/assets"
start "$work/asset-retain"
test "$(cat "$work/case/started")" = started || fail_test 'server did not start after retention failed'
test "$(served)" = "$work/case/image" || fail_test 'failed retention must serve the image assets'
grep -q 'ASSET RETENTION FAILED' "$work/case/log" || fail_test 'failure was not logged loudly'
test -z "$(ls -A "$work/case/outside")" || fail_test 'wrote through the symlink'

# 3. Retention fails after copying the whole build (for example while pruning).
#    The volume is complete, so open tabs keep their older files.
setup
cat > "$work/case/retain-late-failure" <<'EOF'
#!/bin/sh
mkdir -p "$2/assets"
cp "$1"/* "$2/assets/"
echo 'asset-retain: No space left on device' >&2
exit 1
EOF
chmod +x "$work/case/retain-late-failure"
start "$work/case/retain-late-failure"
test "$(cat "$work/case/started")" = started || fail_test 'server did not start after a late failure'
test "$(served)" = "$work/case/volume/assets" || fail_test 'complete volume should still be served'
grep -q 'ASSET RETENTION FAILED' "$work/case/log" || fail_test 'late failure was not logged'

# 4. Retention fails before copying anything (full disk, permissions).
setup
start false
test "$(cat "$work/case/started")" = started || fail_test 'server did not start after an early failure'
test "$(served)" = "$work/case/image" || fail_test 'incomplete volume must not be served'
grep -q 'ASSET RETENTION FAILED' "$work/case/log" || fail_test 'early failure was not logged'

# 5. A missing retention helper cannot stop the server either.
setup
start "$work/case/no-such-helper"
test "$(cat "$work/case/started")" = started || fail_test 'server did not start without the helper'
test "$(served)" = "$work/case/image" || fail_test 'missing helper must serve the image assets'

printf 'Web start tests passed\n'
