#!/bin/sh
# The stage 1 gate: the native app opens a document, edits it with vim, saves with :w and ⌘S,
# takes the edits out again and quits with ⌘Q. It makes three commits on the document, so use
# a scratch one. The app comes to the front while it runs: menu keys need the active app.
#   mac/gate.sh <document> [folder for screenshots]
#   mac/gate.sh --build <document> [folder]    edit, build, PDF, SyncTeX, ␣ keys; five commits
#   mac/gate.sh --chat <document> [folder]     a Claude session; spends a little of the credential
#   mac/gate.sh --parity <document> [folder]   home, comments, palette, files, history, boards
#   mac/gate.sh --scroll <document>            how smoothly its PDF scrolls; saves nothing
#   mac/gate.sh --look <document> [folder]     opens it and switches tabs; saves nothing
set -eu
cd "$(dirname "$0")"
look=0
[ "${1:-}" = --look ] && { look=1; shift; }
[ "${1:-}" = --build ] && { look=build; shift; }
[ "${1:-}" = --chat ] && { look=chat; shift; }
[ "${1:-}" = --parity ] && { look=parity; shift; }
[ "${1:-}" = --scroll ] && { look=scroll; shift; }
out="$(mktemp -t texdojo-gate)"
trap 'rm -f "$out"' EXIT
open -n -W --stdout "$out" --stderr "$out" --env TEXDOJO_GATE="${1:?which document}" \
  --env TEXDOJO_GATE_OUT="${2:-}" --env TEXDOJO_GATE_LOOK="$look" "build/TeX dojo native.app"
cat "$out"
grep -q "^GATE PASSED" "$out"
