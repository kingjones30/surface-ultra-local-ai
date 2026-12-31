#!/usr/bin/env bash
# Starts the app with its own data folder and leaves it running. Prints its process id. tools/try.sh [data folder]
# SU_LOOKS="contrast calm large": as if Windows had these settings. SU_BIN: another folder with the programs.
cd "$(dirname "$0")/.." || exit 1
data=${1:-.try}; mkdir -p "$data"
export SUPER_ULTRA_NATIVE_DATA; SUPER_ULTRA_NATIVE_DATA=$(cygpath -w "$(cd "$data" && pwd)")
export SUPER_ULTRA_TEXTS="$SUPER_ULTRA_NATIVE_DATA\\texts.jsonl" SUPER_ULTRA_TRACE=1 SUPER_ULTRA_OFFLINE=${OFFLINE-1} SUPER_ULTRA_LOOKS=${SU_LOOKS-}
powershell -NoProfile -Command "(Start-Process -FilePath '$(cygpath -w "$PWD/${SU_BIN-.build}/SuperUltra.exe")' -PassThru).Id" | tr -d '\r'
