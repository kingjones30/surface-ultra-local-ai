#!/usr/bin/env bash
# Feeds every reader of outside data with broken data. tools/fuzz.sh [seconds per target] [target ...]
# A finding stops its target; the data that did it is kept in .build/fuzz/<target>-crash-*.
cd "$(dirname "$0")/.." || exit 1
seconds=${1:-60}; shift; targets=${*:-json zip files text document address routes answer mcp egress pattern pdf}
cmd //c "tools\\fuzz.cmd" > .build/fuzz.txt 2>&1 || { grep -E "error|warning C" .build/fuzz.txt | head; echo "NOT compiled"; exit 1; }
cd .build/fuzz || exit 1
for t in $targets; do
  mkdir -p "corpus/$t"; [ -d "../../tests/fuzz/seed/$t" ] && seed="../../tests/fuzz/seed/$t" || seed=
  FUZZ=$t ./fuzz.exe "corpus/$t" $seed -max_total_time="$seconds" -max_len=65536 -timeout=10 -rss_limit_mb=2048 -artifact_prefix="$t-" -print_final_stats=1 > "$t.txt" 2>&1 &
done
wait; bad=0
for t in $targets; do
  if grep -qE "ERROR: |BROKEN RULE" "$t.txt"; then bad=1; echo "$t: FOUND"; grep -E "ERROR: |BROKEN RULE|SUMMARY|    #[0-9] .*(core|engine|fuzz)\\\\" "$t.txt" | head -8; else echo "$t: nothing found, $(grep -oE 'number_of_executed_units: *[0-9]+' "$t.txt" | grep -oE '[0-9]+$') inputs"; fi
done
exit $bad
