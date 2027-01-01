#!/usr/bin/env bash
# Every test that needs no engine, no download and no window, side by side: about 20 seconds after a build.
# tools/test.sh [folder with the programs]
cd "$(dirname "$0")/.." || exit 1
bin=${1:-.build}; out=$(mktemp -d); failed=0
part() {
  local name=$1; shift
  timeout ${PART_MAX:-1500} "$@" > "$out/$name.txt" 2>&1; local r=$?
  [ $r != 124 ] || echo "FAIL it did not end in ${PART_MAX:-1500} s" >> "$out/$name.txt"
  [ $r = 0 ] || echo "$name" >> "$out/failed"
}
part core bash tools/test-core.sh "$bin" &
part rules bash -c 'node tests/vectors.mjs "$0/vectors.json" && "$0/logic_test.exe" "$0/vectors.json"' "$bin" &
part sound "$bin/sound_test.exe" &
part ui "$bin/ui_test.exe" &
part guard "$bin/guard_test.exe" "$bin/SuperUltra.exe" &
part parity node tests/parity.mjs &
part layers node tests/layers.mjs &
part wiring node tests/wiring.mjs &
part signing pwsh -NoProfile -NonInteractive -File tests/signing.ps1 &
wait
for f in "$out"/*.txt; do
  name=$(basename "$f" .txt)
  if grep -qx "$name" "$out/failed" 2>/dev/null; then failed=1; echo "== $name FAILED"; grep -E "FAIL" "$f" | head -60; grep -vE "^ok|FAIL" "$f" | tail -20; else echo "== $name: $(tail -1 "$f")"; fi
done
rm -rf "$out"; exit $failed
