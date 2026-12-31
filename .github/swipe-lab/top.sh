#!/bin/bash
set -u
log="$RUNNER_TEMP/top.log"; : > "$log"
PACE=1 node .github/swipe-lab/serve.mjs frontend/dist-new "$log" & server=$!
sleep 1
perl -e 'alarm shift; exec @ARGV' 700 xcodebuild test-without-building -project .github/swipe-lab/Lab.xcodeproj -scheme Lab -destination "id=$UDID" -derivedDataPath "$RUNNER_TEMP/dd" -only-testing:"UITests/Swipe/testTop" 2>&1 | grep -E "error|failed|crash" | head -20
sleep 1; kill $server
node .github/swipe-lab/top.mjs "$log"

echo RAW; sort -n "$log" | grep -vE "^[0-9]+ y " | head -60
