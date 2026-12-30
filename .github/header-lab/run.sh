#!/bin/bash
# run.sh NAME TEST [URL]
set -u
name=$1; test=$2; url=${3-}
: > "$RUNNER_TEMP/$name.log"
node .github/header-lab/serve.mjs frontend/dist-lab "$RUNNER_TEMP/$name.log" & server=$!
sleep 1
if [ -n "$url" ]; then xcrun simctl openurl "$UDID" "$url"; sleep 15; fi
xcrun simctl io "$UDID" recordVideo --codec h264 --force "$RUNNER_TEMP/$name.mov" 2>/dev/null & rec=$!
sleep 2
date +"# %s000 recording" >> "$RUNNER_TEMP/$name.log"
perl -e 'alarm shift; exec @ARGV' 420 xcodebuild test-without-building -project .github/header-lab/Lab.xcodeproj -scheme Lab -destination "id=$UDID" -derivedDataPath "$RUNNER_TEMP/dd" -only-testing:"UITests/Scroll/$test" 2>&1 | grep -E "error|passed|failed" | head -20
kill -INT $rec; wait $rec
kill $server
echo "::group::$name video"
python3 .github/header-lab/look.py "$RUNNER_TEMP/$name.mov" "$RUNNER_TEMP/$name.log"
echo "::endgroup::"
echo "::group::$name page"
grep -c , "$RUNNER_TEMP/$name.log"
echo "where the page has the header (top, height, viewport offset):"; grep -v '^#' "$RUNNER_TEMP/$name.log" | awk -F, 'NF>6{print $3","$4","$5}' | sort | uniq -c | sort -rn | head -40
grep '^#' "$RUNNER_TEMP/$name.log"; echo PAGE; awk -F, 'NF<5 || $3!=was {print} {was=$3}' "$RUNNER_TEMP/$name.log" | head -900
echo "::endgroup::"
