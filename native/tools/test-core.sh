#!/usr/bin/env bash
# All sections of the core's tests side by side, each at most a minute. tools/test-core.sh [folder with the programs]
cd "$(dirname "$0")/.." || exit 1
bin=${1:-.build}; work=$(cygpath -m "$(mktemp -d)")
node tests/core/archive_cases.mjs "$work/cases" "$bin/fake_engine.exe" && cp "$bin/fake_engine.exe" "$work/engine.exe"
run() {  # program, name, section (the name when it is left out)
  mkdir -p "$work/$2"; cp -r "$work/cases" "$work/engine.exe" "$work/$2/"
  timeout 60 "$bin/$1.exe" "$work/$2" ${3-$2} > "$work/$2.txt" 2>&1 || echo "FAILED $2: exit code $? (124: longer than a minute)" >> "$work/failed"
}
for s in files paths programs links values patterns net archive trust updates download; do run core_test $s & done
for s in settings adopts scripts sign-in full engine shortcut; do run state_test $s & done
run sandbox_test sandbox &
run contain_test contain &
run library_test library &
run setup_test setup &
for s in files filters protection letters lines drawings hostile; do run pdf_test pdf-$s $s & done
for t in "$bin"/*_test.exe; do  # the tests of an edition
  n=$(basename "$t" .exe); case " core_test state_test sandbox_test contain_test library_test setup_test logic_test guard_test sound_test ui_test pdf_test " in *" $n "*) ;; *) run "$n" "$n" & ;; esac
done
wait; cat "$work"/*.txt
for t in "$work"/*.txt; do grep -qE "[1-9][0-9]* (passed|checks)" "$t" || echo "FAILED $(basename "$t" .txt): it checked nothing" >> "$work/failed"; done
[ ! -f "$work/failed" ]; r=$?
[ $r = 0 ] || cat "$work/failed"
rm -rf "$work"; exit $r
