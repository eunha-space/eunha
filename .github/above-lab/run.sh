#!/bin/bash
# run.sh NAME TEST [URL]
set -u
name=$1; test=$2; url=${3-}
: > "$RUNNER_TEMP/$name.log"
node .github/above-lab/serve.mjs frontend/dist-lab "$RUNNER_TEMP/$name.log" & server=$!
sleep 1
if [ -n "$url" ]; then xcrun simctl openurl "$UDID" "$url"; sleep 15; fi
xcrun simctl io "$UDID" recordVideo --codec h264 --force "$RUNNER_TEMP/$name.mov" 2> "$RUNNER_TEMP/rec.txt" & rec=$!
for i in $(seq 600); do grep -q "Recording started" "$RUNNER_TEMP/rec.txt" && break; sleep 0.2; done
echo "# $(perl -MTime::HiRes=time -e 'printf "%d", time*1000') recording" >> "$RUNNER_TEMP/$name.log"
perl -e 'alarm shift; exec @ARGV' 1100 xcodebuild test-without-building -project .github/above-lab/Lab.xcodeproj -scheme Lab -destination "id=$UDID" -derivedDataPath "$RUNNER_TEMP/dd" -only-testing:"UITests/Scroll/$test" > "$RUNNER_TEMP/test.txt" 2>&1 & tests=$!
wait $tests
grep -E "error|passed|failed" "$RUNNER_TEMP/test.txt" | head -20
kill -INT $rec; wait $rec
kill $server
python3 .github/above-lab/look.py "$RUNNER_TEMP/$name.mov" "$RUNNER_TEMP/$name.log"
