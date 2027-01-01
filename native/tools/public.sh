#!/usr/bin/env bash
# Makes the public app's sources from this tree and proves that they stand alone: the public repository's files, native/
# without the folders of an edition, compiled and tested, and not one word about what was left out.
#   tools/public.sh PUBLIC_REPO FOLDER WORDS     the sources go to FOLDER/tree; WORDS: a pattern that must not be there
# SU_REF: which of its branches, main unless said otherwise.
set -eo pipefail
here=$(cd "$(dirname "$0")/../.." && pwd)
public=$1
to=$2
words=${3:?a pattern of words that must not be there}
mkdir -p "$to/tree/native"
tree=$to/tree
find "$tree" -mindepth 1 -maxdepth 1 ! -name native -exec rm -rf {} +
find "$tree/native" -mindepth 1 -maxdepth 1 ! -name .build -exec rm -rf {} +
git -C "$public" archive "${SU_REF:-main}" | tar -x -C "$tree"
git -C "$here" archive HEAD native | tar -x -C "$tree"
for e in "$tree"/native/*/edition.cmake; do [ -f "$e" ] && rm -rf "$(dirname "$e")"; done
if grep -rnilE "$words" "$tree" --exclude-dir=.build; then echo "NAMED in the files above"; exit 1; fi
# Beside the tree, not in it: nothing that empties the tree can reach the packages through this link.
[ -d "$to/node_modules" ] || cmd //c mklink //J "$(cygpath -w "$to/node_modules")" "$(cygpath -w "$here/app/node_modules")" >/dev/null
cd "$tree"
[ -d .git ] || git init -q
git add -A . 2>/dev/null   # the build ships what git tracks
cd native
bash tools/check.sh || exit 1
bash tools/test-core.sh > .build/tests.txt 2>&1 || { cat .build/tests.txt; exit 1; }
grep -c ", 0 failed" .build/tests.txt | sed 's/$/ test programs, nothing failed/'
if tr -d '\0' < .build/SuperUltra.exe | grep -aqiE "$words"; then echo "NAMED in the program"; exit 1; fi
echo "the public copy stands alone"
