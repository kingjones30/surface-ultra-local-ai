#!/usr/bin/env bash
# Compiles what changed and shows only what is wrong. tools/check.sh [targets]
cd "$(dirname "$0")/.." || exit 1
mkdir -p .build; log=.build/make.txt
cmd //c "tools\\make.cmd $*" > $log 2>&1; r=$?
grep -E "(error|warning) [A-Z]+[0-9]+|[A-Za-z]*Error: |CMake Error|ninja: error|unresolved" $log | sed -E 's/.*native.native.//' | cut -c1-260 | sort -u | head -${LINES_MAX:-40}
[ $r = 0 ] && echo "compiled" || echo "NOT compiled"
exit $r
