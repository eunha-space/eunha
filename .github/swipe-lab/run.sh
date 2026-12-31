#!/bin/bash
# run.sh NAME TEST [URL]: for each of the styles in LAB_CSS
set -u
name=$1; test=$2; url=${3-}
export LAB_CSS
n=$(node -p 'JSON.parse(process.env.LAB_CSS || "[1]").length')
for ((v = 0; v < n; v++)); do
  log="$RUNNER_TEMP/$name-$v.log"
  : > "$log"
  node .github/swipe-lab/serve.mjs frontend/dist-lab "$log" & server=$!
  sleep 1
  if [ -n "$url" ]; then xcrun simctl openurl "$UDID" "$url?v=$v"; sleep 12; fi
  perl -e 'alarm shift; exec @ARGV' 600 xcodebuild test-without-building -project .github/swipe-lab/Lab.xcodeproj -scheme Lab -destination "id=$UDID" -derivedDataPath "$RUNNER_TEMP/dd" -only-testing:"UITests/Swipe/$test" 2>&1 | grep -E "error|failed|crash" | head -20
  kill $server
  echo "VARIANT $v $(node -p "JSON.parse(process.env.LAB_CSS || '[1]')[$v]")"
  node .github/swipe-lab/look.mjs "$log"
done
