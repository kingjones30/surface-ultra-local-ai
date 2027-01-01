#!/usr/bin/env bash
# All sections of the core's tests side by side, as many at once as the PC has processors, each at most a minute
# (fifteen on a small PC, where one start of PowerShell can take ten seconds). tools/test-core.sh [folder with the programs]
cd "$(dirname "$0")/.." || exit 1
bin=${1:-.build}; work=$(cygpath -m "$(mktemp -d)")
cores=$(nproc); most=$((cores < 4 ? 4 : cores)); limit=$((cores < 8 ? 900 : 60))
node tests/core/archive_cases.mjs "$work/cases" "$bin/fake_engine.exe" && cp "$bin/fake_engine.exe" "$work/engine.exe"
one() {
  local r; timeout $limit "$bin/$1.exe" "$work/$2" $3 > "$work/$2.txt" 2>&1; r=$?
  [ $r = 0 ] || echo "FAILED $2: exit code $r (124: longer than $limit s), last: $(grep '^ok ' "$work/$2.txt" | tail -1)" >> "$work/failed"
}
run() {  # program, name, section (the name when it is left out)
  while [ "$(jobs -rp | wc -l)" -ge $most ]; do wait -n; done
  mkdir -p "$work/$2"; cp -r "$work/cases" "$work/engine.exe" "$work/$2/"
  one "$1" "$2" "${3-$2}" &
}
for s in scripts sign-in engine settings adopts full shortcut; do run state_test $s; done   # the longest go first
for t in "$bin"/*_test.exe; do  # the tests of an edition too
  n=$(basename "$t" .exe); case " core_test state_test sandbox_test contain_test library_test setup_test logic_test guard_test sound_test ui_test pdf_test " in *" $n "*) ;; *) run "$n" "$n" ;; esac
done
run sandbox_test sandbox
run contain_test contain
run library_test library
run setup_test setup
for s in files paths programs links values patterns net archive trust updates download; do run core_test $s; done
for s in files filters protection letters lines drawings hostile; do run pdf_test pdf-$s $s; done
wait; grep -hv "^ok " "$work"/*.txt
for t in "$work"/*.txt; do grep -qE "[1-9][0-9]* (passed|checks)" "$t" || echo "FAILED $(basename "$t" .txt): it checked nothing" >> "$work/failed"; done
[ ! -f "$work/failed" ]; r=$?
[ $r = 0 ] || cat "$work/failed"
rm -rf "$work"; exit $r
