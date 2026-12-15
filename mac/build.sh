#!/bin/sh
# Builds the native macOS app: the web editor bundle, the Xcode project, then the app.
#   mac/build.sh            Debug build, at mac/build/TeX dojo native.app
#   mac/build.sh release    Release build
#   mac/build.sh test       the Swift unit tests
# VERSION, BUILD and SPARKLE_PUBLIC_KEY in the environment go into the app (the release sets them).
#   mac/build.sh run        Debug build, then open it
set -eu
cd "$(dirname "$0")"
command -v xcodegen >/dev/null || { echo "xcodegen is missing: brew install xcodegen" >&2; exit 1; }
what="${1:-debug}"
config=Debug
app="build/TeX dojo native.app"
# a failed build must not leave the last one to be run by mistake
[ "$what" = test ] || rm -rf "$app"
[ "$what" = release ] && config=Release
(cd .. && node scripts/build-mac.mjs)
xcodegen generate --quiet
action=build
[ "$what" = test ] && action=test
xcodebuild -project TeXDojo.xcodeproj -scheme TeXDojo -configuration "$config" \
  -destination "platform=macOS,arch=arm64" -derivedDataPath build/derived -quiet \
  MARKETING_VERSION="${VERSION:-0.1.0}" CURRENT_PROJECT_VERSION="${BUILD:-1}" SPARKLE_PUBLIC_KEY="${SPARKLE_PUBLIC_KEY:-}" "$action"
[ "$what" = test ] && exit 0
ditto "build/derived/Build/Products/$config/TeX dojo native.app" "$app"
echo "Built mac/$app ($config)"
[ "$what" = run ] && open "$app"
exit 0
