#!/bin/sh
# Signs the built app for release: Sparkle's helpers first, inside out, then the app, all with
# the hardened runtime.
#   mac/sign.sh <identity> [app]      "-" signs ad hoc, which only checks this script
set -eu
identity="${1:?which signing identity}"
app="${2:-$(dirname "$0")/build/TeX dojo native.app}"
sparkle="$app/Contents/Frameworks/Sparkle.framework"
stamp=--timestamp
[ "$identity" = - ] && stamp=--timestamp=none
sign() { codesign --force --options runtime "$stamp" --sign "$identity" "$@"; }
sign "$sparkle/Versions/B/XPCServices/Installer.xpc"
sign --preserve-metadata=entitlements "$sparkle/Versions/B/XPCServices/Downloader.xpc"
sign "$sparkle/Versions/B/Autoupdate"
sign "$sparkle/Versions/B/Updater.app"
sign "$sparkle"
sign "$app"
codesign --verify --deep --strict --verbose=1 "$app"
