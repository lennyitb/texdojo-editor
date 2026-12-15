#!/bin/sh
# The stage 1 gate: the native app opens a document, edits it with vim, saves it with :w,
# then takes the edit out again. It makes two commits on the document, so use a scratch one.
# The app comes to the front while it runs: menu keys only work in the active app.
#   mac/gate.sh <document> [folder for screenshots]
set -eu
cd "$(dirname "$0")"
out="$(mktemp -t texdojo-gate)"
trap 'rm -f "$out"' EXIT
open -n -W --stdout "$out" --stderr "$out" --env TEXDOJO_GATE="${1:?which document}" --env TEXDOJO_GATE_OUT="${2:-}" "build/TeX dojo native.app"
cat "$out"
grep -q "^GATE PASSED" "$out"
