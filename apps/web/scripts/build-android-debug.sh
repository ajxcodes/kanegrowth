#!/usr/bin/env bash
# AC1 (Android half) on a Linux host: build the debug APK without any hand-exported environment.
#
# Resolves the Android SDK/NDK/build-tools and JDK 17, creates the prefixed `llvm-*` binutils that
# `openssl-src` (vendored by SQLCipher) looks for, then runs the same `tauri android build` the
# documentation describes. Temporary binutils symlinks live outside the repo (in $TMPDIR).
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$repo_root"

fail() {
    echo "build-android-debug: $*" >&2
    exit 1
}

newest_dir() {
    # `find` on a missing directory exits 1, and with `set -e` that would abort the script
    # before the caller can print its named `fail` message.
    [ -d "$1" ] || return 0
    find "$1" -mindepth 1 -maxdepth 1 -type d 2>/dev/null | sort -V | tail -n 1 || true
}

# --- Rust -------------------------------------------------------------------------------------
export PATH="$HOME/.cargo/bin:$PATH"
command -v cargo >/dev/null 2>&1 || fail "cargo is not on PATH; install Rust (https://rustup.rs)"
command -v rustup >/dev/null 2>&1 || fail "rustup is not on PATH; install Rust (https://rustup.rs)"

# Optional ABI argument: defaults to the release ABI so every existing caller keeps working, and
# `x86_64` lets a KVM emulator run the exact build under test (issue #48).
abi="${1:-aarch64}"
case "$abi" in
    aarch64) rust_target=aarch64-linux-android ;;
    armv7) rust_target=armv7-linux-androideabi ;;
    i686) rust_target=i686-linux-android ;;
    x86_64) rust_target=x86_64-linux-android ;;
    *) fail "unknown Android ABI '$abi'; expected one of aarch64, armv7, i686, x86_64" ;;
esac
if ! rustup target list --installed | grep -qx "$rust_target"; then
    fail "missing Rust target $rust_target; run: rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android"
fi

# --- Android SDK / NDK / build-tools ----------------------------------------------------------
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
[ -d "$ANDROID_HOME" ] || fail "Android SDK not found at $ANDROID_HOME; install the SDK or set ANDROID_HOME"

ndk_dir="$(newest_dir "$ANDROID_HOME/ndk")"
[ -n "$ndk_dir" ] || fail "no Android NDK under $ANDROID_HOME/ndk; install via sdkmanager \"ndk;27.0.12077973\""
export NDK_HOME="$ndk_dir"

build_tools_dir="$(newest_dir "$ANDROID_HOME/build-tools")"
[ -n "$build_tools_dir" ] || fail "no Android build-tools under $ANDROID_HOME/build-tools; install via sdkmanager \"build-tools;36.0.0\""

# --- JDK 17 ------------------------------------------------------------------------------------
if [ -z "${JAVA_HOME:-}" ] || [ ! -x "${JAVA_HOME:-}/bin/java" ]; then
    for candidate in /usr/lib/jvm/java-17-openjdk-amd64 /usr/lib/jvm/java-17-openjdk; do
        if [ -x "$candidate/bin/java" ]; then
            JAVA_HOME="$candidate"
            break
        fi
    done
fi
if [ -z "${JAVA_HOME:-}" ] || [ ! -x "${JAVA_HOME:-}/bin/java" ]; then
    command -v java >/dev/null 2>&1 || fail "JDK 17 is required but java was not found; install openjdk-17-jdk or set JAVA_HOME"
    JAVA_HOME="$(dirname "$(dirname "$(readlink -f "$(command -v java)")")")"
fi
export JAVA_HOME
case "$("$JAVA_HOME/bin/java" -version 2>&1)" in
    *'"17.'* | *'version "17'*) ;;
    *) fail "JAVA_HOME ($JAVA_HOME) is not JDK 17; the Android Gradle plugin pins 17" ;;
esac

# --- Prefixed NDK binutils for openssl-src ----------------------------------------------------
case "$(uname -s)" in
    Linux) ndk_host="linux-x86_64" ;;
    Darwin) ndk_host="darwin-x86_64" ;;
    *) fail "unsupported host $(uname -s); run this on Linux or macOS" ;;
esac
ndk_bin="$ndk_dir/toolchains/llvm/prebuilt/$ndk_host/bin"
[ -d "$ndk_bin" ] || fail "NDK LLVM toolchain not found at $ndk_bin; reinstall the NDK"

binutils_dir="$(mktemp -d "${TMPDIR:-/tmp}/kanegrowth-ndk-binutils.XXXXXX")"
for prefix in aarch64-linux-android armv7a-linux-androideabi i686-linux-android x86_64-linux-android; do
    for tool in ar ranlib strip nm objcopy; do
        ln -sf "$ndk_bin/llvm-$tool" "$binutils_dir/$prefix-$tool"
    done
done
export PATH="$binutils_dir:$build_tools_dir:$PATH"

echo "build-android-debug: ANDROID_HOME=$ANDROID_HOME"
echo "build-android-debug: NDK_HOME=$NDK_HOME"
echo "build-android-debug: JAVA_HOME=$JAVA_HOME"
echo "build-android-debug: binutils=$binutils_dir"

exec pnpm --filter kanegrowth-web run tauri:android -- build --apk --debug --target "$abi"
