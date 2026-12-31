#!/usr/bin/env bash
# Uses the app for a long time and watches whether it grows. tools/soak.sh [minutes]
# It runs a copy of the programs, so building can go on.
# One round (tests/window/tour.txt) visits every page. After the first tenth nothing may grow any more: not the memory,
# not the handles, not the drawing objects. At the end it is left alone for a minute and must do next to nothing.
cd "$(dirname "$0")/.." || exit 1
minutes=${1:-60}; bin=.try/soak-bin; data=.try/soak; rm -rf .try/soak .try/soak-bin; mkdir -p $data $bin
cp -r .build/SuperUltra.exe .build/drive.exe .build/Licences.txt .build/repo $bin/ || exit 1
echo '{"routerPort":9991}' > $data/settings.json
python -B tests/window/fake_router.py > .try/soak-router.log 2>&1 & router=$!
pid=$(SU_BIN=$bin bash tools/try.sh "$data")
trap 'kill $router 2>/dev/null; powershell -NoProfile -Command "Stop-Process -Id $pid -ErrorAction SilentlyContinue"' EXIT
sleep 4
printf 'wait Skip 20\nclick Skip\nclick System\n' > .try/soak-begin.txt
"$bin/drive.exe" "$pid" .try/soak-begin.txt > .try/soak.txt 2>&1 || { tail -5 .try/soak.txt; exit 1; }
pwsh -NoProfile -File tools/soak.ps1 -Id "$pid" -Minutes "$minutes" -Drive "$bin/drive.exe" -Round tests/window/tour.txt
