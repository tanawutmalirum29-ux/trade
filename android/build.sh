#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
: "${ANDROID_HOME:?Set ANDROID_HOME to an SDK with platform and build-tools 35}"
: "${PULSE_KEYSTORE:?Set PULSE_KEYSTORE to a private signing keystore outside the repository}"
: "${PULSE_STORE_PASS:?Provide keystore password via environment}"
tools="${ANDROID_HOME}/build-tools/35.0.0"
platform="${ANDROID_HOME}/platforms/android-35/android.jar"
mkdir -p build/deps build/classes build/dex
dep(){
    local file="build/deps/${1##*/}"
    if [[ ! -e "$file" ]]; then
        curl --retry 2 -fsSL "https://repo.maven.apache.org/maven2/$1" -o "$file"
    fi
    echo "$2  $file" | sha256sum -c -
}
dep com/google/zxing/core/3.5.4/core-3.5.4.jar 71de5d89341b5fcf5dd89da7f44e84d825d0e084cdf3ec77c9abe26b0f0ceb13
dep com/squareup/okhttp3/okhttp/3.14.9/okhttp-3.14.9.jar 2570fab55515cbf881d7a4ceef49fc515490bc027057e666776a2832465aeca0
dep com/squareup/okio/okio/1.17.5/okio-1.17.5.jar 19a7ff48d86d3cf4497f7f250fbf295f430c13a528dd5b7b203f821802b886ad
rm -rf build/classes build/dex
mkdir -p build/classes build/dex
"$tools/aapt2" compile --dir res -o build/res.zip
"$tools/aapt2" link -A assets -I "$platform" --manifest AndroidManifest.xml --java build/gen -o build/base.apk build/res.zip
javac -encoding UTF-8 -source 8 -target 8 -bootclasspath "$platform:$tools/core-lambda-stubs.jar" \
    -classpath 'build/deps/*' -d build/classes src/io/pulsetrade/share/*.java build/gen/io/pulsetrade/share/R.java
jar cf build/classes.jar -C build/classes .
"$tools/d8" --release --min-api 34 --lib "$platform" --output build/dex build/classes.jar build/deps/*.jar
(cd build/dex && zip -q -0 ../base.apk classes*.dex)
"$tools/zipalign" -f 4 build/base.apk build/aligned.apk
"$tools/apksigner" sign --ks "$PULSE_KEYSTORE" --ks-pass env:PULSE_STORE_PASS --v4-signing-enabled false \
    --out build/PulseIQShare.apk build/aligned.apk
"$tools/apksigner" verify --verbose --print-certs build/PulseIQShare.apk
cp build/PulseIQShare.apk ../static/PulseIQShare.apk
sha256sum ../static/PulseIQShare.apk
