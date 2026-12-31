#!/usr/bin/env bash
# Every test that needs no engine, no download and no window, side by side: about 20 seconds after a build.
# tools/test.sh [folder with the programs]
cd "$(dirname "$0")/.." || exit 1
bin=${1:-.build}; out=$(mktemp -d); failed=0
part() { local name=$1; shift; "$@" > "$out/$name.txt" 2>&1 || echo "$name" >> "$out/failed"; }
rules() { node tests/vectors.mjs "$bin/vectors.json" && "$bin/logic_test.exe" "$bin/vectors.json"; }
part core bash tools/test-core.sh "$bin" &
part rules rules &
part sound "$bin/sound_test.exe" &
part ui "$bin/ui_test.exe" &
part guard "$bin/guard_test.exe" "$bin/SuperUltra.exe" &
part parity node tests/parity.mjs &
part layers node tests/layers.mjs &
part wiring node tests/wiring.mjs &
wait
for f in "$out"/*.txt; do
  name=$(basename "$f" .txt)
  if grep -qx "$name" "$out/failed" 2>/dev/null; then failed=1; echo "== $name FAILED"; grep -v "^ok" "$f" | tail -40; else echo "== $name: $(tail -1 "$f")"; fi
done
rm -rf "$out"; exit $failed
