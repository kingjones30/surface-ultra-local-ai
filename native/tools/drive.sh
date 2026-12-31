#!/usr/bin/env bash
# Starts the app with its own data folder, runs one script of tests/window/drive.cpp against it and closes it again.
#   tools/drive.sh SCRIPT.txt [data folder]
cd "$(dirname "$0")/.." || exit 1
data=${2:-.try/$(basename "$1" .txt)}; mkdir -p "$data"
rm -f "$data/state.json"   # as at the very first start: the tour is open, setup is not done
[ -f "$data/settings.json" ] || echo '{"routerPort":9991}' > "$data/settings.json"   # not the router of this PC
[ ! -d "${1%.txt}.data" ] || cp -r "${1%.txt}.data/." "$data/"   # what the app finds already there
pid=$(bash tools/try.sh "$data")
timeout "${SECONDS_MAX:-60}" .build/drive.exe "$pid" "$1"; r=$?
powershell -NoProfile -Command "Stop-Process -Id $pid -ErrorAction SilentlyContinue"
exit $r
