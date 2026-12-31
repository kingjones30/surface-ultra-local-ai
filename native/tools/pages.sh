#!/usr/bin/env bash
# Uses every page of the app like a person with a screen reader and a keyboard (tests/window/pages), three windows at a
# time, each with a data folder of its own and a router that is only played. About two minutes.
#   tools/pages.sh [page ...]          pictures and what was said: .try/pages
cd "$(dirname "$0")/.." || exit 1
out=.try/pages; mkdir -p "$out" .build/try
python -B tests/window/fake_router.py > "$out/router.log" 2>&1 & router=$!
python -B tests/window/fake_auto.py 9994 > "$out/auto.log" 2>&1 & auto=$!
# another router for the panel beside the clock, with models that have a recipe
python -B tests/window/fake_router.py 9992 gemma-4-e4b-fast gemma-4-12b-fast muse-glimmer-30b-fast > "$out/router2.log" 2>&1 & router2=$!
trap 'kill $router $auto $router2 2>/dev/null' EXIT
one() {
  rm -rf "$out/$1"; mkdir -p "$out/$1"
  bash tools/drive.sh "tests/window/pages/$1.txt" "$out/$1" > "$out/$1.txt" 2>&1 || echo "$1" >> "$out/failed"
  local again=tests/window/pages/$1_reopen.txt   # the same data in a new start
  if [ -f "$again" ]; then bash tools/drive.sh "$again" "$out/$1" >> "$out/$1.txt" 2>&1 || echo "$1 (opened again)" >> "$out/failed"; fi
}
export SECONDS_MAX=${SECONDS_MAX:-150}
rm -f "$out/failed"
pages=("$@")
[ $# -gt 0 ] || for f in tests/window/pages/*.txt; do n=$(basename "$f" .txt); [[ $n == *_reopen ]] || pages+=("$n"); done
for p in "${pages[@]}"; do
  while [ "$(jobs -rp | wc -l)" -gt 5 ]; do wait -n; done   # three of these jobs are the played servers
  one "$p" &
done
while [ "$(jobs -rp | wc -l)" -gt 3 ]; do wait -n; done
if [ $# -eq 0 ]; then
  pwsh -NoProfile -File tests/window/again.ps1 .build/SuperUltra.exe "$out/again" > "$out/again.txt" 2>&1 || echo again >> "$out/failed"
  pages+=(again)
fi
for p in "${pages[@]}"; do echo "$p: $(grep -E '^FAIL|^window:' "$out/$p.txt" | tr '\n' ' ')"; done
[ ! -f "$out/failed" ] || { echo "failed: $(tr '\n' ' ' < "$out/failed")"; exit 1; }
