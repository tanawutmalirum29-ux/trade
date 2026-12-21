#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ ! -e android/build/json.jar ]]; then
    curl -fsSL https://repo.maven.apache.org/maven2/org/json/json/20250517/json-20250517.jar -o android/build/json.jar
fi
echo '3ea61b2a06e31edf1c91134fe9106b0ebb16628be169f3db75bc7a2b06b45796  android/build/json.jar' | sha256sum -c -
node --test tests/phone.js
