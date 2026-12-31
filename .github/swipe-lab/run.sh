#!/bin/bash
# run.sh NAME TEST [URL]: once for each of the builds
set -u
name=$1; test=$2; url=${3-}
v=0
for dist in dist-now dist-new; do
  log="$RUNNER_TEMP/$dist.log"
  : > "$log"
  node .github/swipe-lab/serve.mjs frontend/$dist "$log" & server=$!
  sleep 1
  if [ -n "$url" ]; then xcrun simctl openurl "$UDID" "$url?v=$v"; sleep 10; fi
  xcrun simctl io "$UDID" recordVideo --codec h264 --force "$RUNNER_TEMP/$dist.mov" 2> /dev/null & rec=$!
  sleep 4
  perl -e 'alarm shift; exec @ARGV' 600 xcodebuild test-without-building -project .github/swipe-lab/Lab.xcodeproj -scheme Lab -destination "id=$UDID" -derivedDataPath "$RUNNER_TEMP/dd" -only-testing:"UITests/Swipe/$test" 2>&1 | grep -E "error|failed|crash" | head -20
  kill -INT $rec; wait $rec
  kill $server
  echo "BUILD $dist"
  node .github/swipe-lab/look.mjs "$log" | grep -E "^(ok|BETWEEN|OTHER|DRAWER|NOT|TOTAL|LAGS)"
  node .github/swipe-lab/lands.mjs "$log" "$RUNNER_TEMP/$dist.mov"
done
# 2
