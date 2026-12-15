#!/bin/sh
# Run once, by the repository's owner, to let v* tags publish the native app's updates:
#   1. makes the Sparkle update key in your login Keychain (or finds the one it made before) and
#      stores it as the SPARKLE_ED_PRIVATE_KEY secret of lennyitb/texdojo-editor;
#   2. makes a key that may push to lennyitb/texdojo-homepage, adds it there as a deploy key and
#      stores it as the HOMEPAGE_DEPLOY_KEY secret.
# macOS may ask to let generate_keys use the Keychain. No private key is printed, and the copies
# made on the way are deleted. Keep the Keychain item: installed apps trust only that key.
set -eu
umask 077
cd "$(dirname "$0")"
editor=lennyitb/texdojo-editor
homepage=lennyitb/texdojo-homepage
keys=build/derived/SourcePackages/artifacts/sparkle/Sparkle/bin/generate_keys
[ -x "$keys" ] || { echo "Run mac/build.sh first: it fetches Sparkle's tools" >&2; exit 1; }
gh auth status >/dev/null
dir="$(mktemp -d)"
trap 'rm -rf "$dir"' EXIT

"$keys" --account zone.lenny.texdojo.native >/dev/null
"$keys" --account zone.lenny.texdojo.native -x "$dir/sparkle" >/dev/null
swift public-key.swift < "$dir/sparkle" >/dev/null
gh secret set SPARKLE_ED_PRIVATE_KEY --repo "$editor" < "$dir/sparkle"

if gh secret list --repo "$editor" | grep -q '^HOMEPAGE_DEPLOY_KEY'; then
  echo "HOMEPAGE_DEPLOY_KEY is already set; left as it is"
else
  ssh-keygen -q -t ed25519 -N "" -C "texdojo-editor native releases" -f "$dir/homepage"
  gh repo deploy-key add "$dir/homepage.pub" --repo "$homepage" --allow-write --title "texdojo-editor native releases"
  gh secret set HOMEPAGE_DEPLOY_KEY --repo "$editor" < "$dir/homepage"
fi
echo "Done. The next v* tag publishes the native app."
