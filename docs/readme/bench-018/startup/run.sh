#!/bin/bash
set -euo pipefail
if [[ $# != 3 ]]; then
    echo 'usage: ./run.sh SIFT_APP JPEG_SOURCE_DIR NEW_WORK_DIR' >&2
    exit 2
fi
here="$(cd "$(dirname "$0")" && pwd)"
app="$(cd "$1" && pwd)"
source_dir="$(cd "$2" && pwd)"
mkdir "$3" # never reuse an old cache or replace an existing directory
out="$(cd "$3" && pwd)"
python3 "$here/prepare.py" "$source_dir" "$out/JPEG-1000"
xcrun swiftc -parse-as-library -O -swift-version 5 -target arm64-apple-macosx14.0 \
    "$here/measure.swift" -o "$out/firstscreen"
for run in warmup run-1 run-2 run-3; do
    "$out/firstscreen" "$app" "$out/JPEG-1000" "$out/$run"
    sleep 1
done
python3 "$here/summarize.py" "$out"
