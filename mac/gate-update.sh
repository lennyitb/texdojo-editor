#!/bin/sh
# Updates one local build to the next through Sparkle, with a throwaway key and a feed on this
# Mac. Nothing is published and no Keychain is touched.
set -eu
cd "$(dirname "$0")"
dir="$(mktemp -d -t texdojo-update)"
server=""
trap '[ -z "$server" ] || { kill "$server"; wait "$server" 2>/dev/null || true; }; rm -rf "$dir"' EXIT
head -c 32 /dev/urandom | base64 > "$dir/key"
SPARKLE_PUBLIC_KEY="$(swift public-key.swift < "$dir/key")"; export SPARKLE_PUBLIC_KEY
VERSION=0.0.2 BUILD=2 ./build.sh
mkdir "$dir/feed" "$dir/app"
./sign.sh - 2>&1 # only to check the script: an ad-hoc app cannot load Sparkle with the hardened runtime
VERSION=0.0.2 BUILD=2 ./build.sh >/dev/null
ditto -c -k --keepParent "build/TeX dojo native.app" "$dir/feed/new.zip"
port=8765
signature="$(build/derived/SourcePackages/artifacts/sparkle/Sparkle/bin/sign_update --ed-key-file "$dir/key" "$dir/feed/new.zip")"
node ../scripts/appcast.mjs "$dir/feed/appcast.xml" 0.0.2 2 "http://localhost:$port/new.zip" "$signature"
VERSION=0.0.1 BUILD=1 ./build.sh
ditto "build/TeX dojo native.app" "$dir/app/TeX dojo native.app"
python3 -I -m http.server "$port" --bind 127.0.0.1 --directory "$dir/feed" >/dev/null 2>&1 & server=$!
sleep 1
open -n -W --stdout "$dir/out" --stderr "$dir/out" --env TEXDOJO_FEED="http://localhost:$port/appcast.xml" "$dir/app/TeX dojo native.app" --args -SUAutomaticallyUpdate YES
cat "$dir/out"
for i in 1 2 3 4 5 6 7 8 9 10; do
  now="$(defaults read "$dir/app/TeX dojo native.app/Contents/Info" CFBundleShortVersionString 2>/dev/null || true)"
  [ "$now" = 0.0.2 ] && { echo "ok   the app is now $now"; echo "GATE PASSED"; exit 0; }
  sleep 1
done
echo "FAIL the app is still ${now:-gone}"
exit 1
