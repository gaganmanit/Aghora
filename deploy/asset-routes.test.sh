#!/bin/sh
# Exercise a local, built ERP behind Caddy. Never target a live deployment.
set -eu
port=$1
case "$port" in ''|*[!0-9]*) exit 2;; esac
base="http://127.0.0.1:$port"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
# Docker can accept a TCP connection and reset it before Caddy has started.
# Retry only the readiness read. Stale links and cache errors must fail immediately.
attempt=0
until curl -fsS --max-time 3 -o "$work/index" "$base/index.html" && test -s "$work/index"; do
    attempt=$((attempt + 1))
    if [ "$attempt" -ge 9 ]; then
        echo "Local ERP web server did not return the application page" >&2
        exit 1
    fi
    sleep 1
done
id=8ae49cd4-d8e3-43ac-8558-5040b6080c76
upper=$(printf '%s' "$id" | tr '[:lower:]' '[:upper:]')
for path in /assets /assets/ /assets/new /assets/new/ "/assets/$id" "/assets/$upper/?tab=history" \
    /assets/write-offs /assets/write-offs/ "/assets/write-offs/$id" "/assets/write-offs/$id/"; do
    echo "Checking $path"
    curl -fsS -D "$work/headers" -o "$work/page" "$base$path"
    cmp "$work/index" "$work/page"
    grep -iq '^cache-control: no-cache' "$work/headers"
    grep -iq '^content-type: text/html' "$work/headers"
done
entry=$(sed -n 's|.*src="\(/assets/index-[^"]*\.js\)".*|\1|p' "$work/index" | head -1)
test -n "$entry"
curl -fsS -D "$work/headers" -o "$work/script" "$base$entry"
grep -iq '^cache-control: .*immutable' "$work/headers"
grep -iq '^content-type: .*javascript' "$work/headers"
style=$(sed -n 's|.*href="\(/assets/index-[^"]*\.css\)".*|\1|p' "$work/index" | head -1)
test -n "$style"
curl -fsS -D "$work/headers" -o "$work/style" "$base$style"
grep -iq '^cache-control: .*immutable' "$work/headers"
grep -iq '^content-type: text/css' "$work/headers"
for path in /assets/missing-Old12345.js /assets/missing-Old12345.css /assets/write-offs/missing-Old12345.js /workbox-missing.js; do
    status=$(curl -sS -D "$work/headers" -o "$work/missing" -w '%{http_code}' "$base$path")
    test "$status" = 404
    if grep -iq '^cache-control: .*immutable' "$work/headers" || cmp -s "$work/missing" "$work/index"; then exit 1; fi
done
echo 'Asset pages, retained build files and missing chunks passed'
