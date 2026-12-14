#!/bin/sh
set -eu
sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-"$HOME/Library/Android/sdk"}}
platform="$sdk/platforms/android-${QQ_ANDROID_API:-36}"
d8="$sdk/build-tools/${QQ_BUILD_TOOLS:-36.0.0}/d8"
out=$1
mkdir -p "$out/classes"
javac --release 8 -cp "$platform/android.jar:$platform/uiautomator.jar:$platform/optional/android.test.base.jar" -d "$out/classes" "$(dirname "$0")/JournalInput.java"
"$d8" --min-api 26 --lib "$platform/android.jar" --classpath "$platform/uiautomator.jar" --classpath "$platform/optional/android.test.base.jar" --output "$out/journal.jar" "$out"/classes/*.class
