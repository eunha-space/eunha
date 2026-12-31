#!/bin/bash
# run.sh NAME TEST [URL]
set -u
name=$1; test=$2; url=${3-}; log="$RUNNER_TEMP/$name.log"
: > "$log"
node .github/swipe-lab/serve.mjs frontend/dist-lab "$log" & server=$!
sleep 1
export LAB_CSS
if [ -n "$url" ]; then xcrun simctl openurl "$UDID" "$url"; sleep 15; fi
perl -e 'alarm shift; exec @ARGV' 1200 xcodebuild test-without-building -project .github/swipe-lab/Lab.xcodeproj -scheme Lab -destination "id=$UDID" -derivedDataPath "$RUNNER_TEMP/dd" -only-testing:"UITests/Swipe/$test" 2>&1 | grep -E "error|passed|failed|crash" | head -20
xcrun simctl io "$UDID" screenshot --type jpeg "$RUNNER_TEMP/s.jpg" >/dev/null 2>&1; sips -Z 500 "$RUNNER_TEMP/s.jpg" >/dev/null; echo "PICTURE $(base64 < "$RUNNER_TEMP/s.jpg" | tr -d '\n')"
kill $server
grep -E "could not|error" "$log" | head
node .github/swipe-lab/look.mjs "$log"
