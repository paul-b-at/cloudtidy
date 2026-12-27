#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "$(uname -s)" == Darwin ]] || { echo 'Requires macOS 26 or newer.' >&2; exit 1; }
major=$(sw_vers -productVersion | cut -d. -f1)
(( major >= 26 )) || { echo 'Requires macOS 26 or newer.' >&2; exit 1; }
# Apple Intelligence needs Apple silicon. `uname -m` reports x86_64 in a Rosetta shell, so ask the hardware instead.
[[ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" == 1 ]] || { echo 'Requires an Apple silicon Mac.' >&2; exit 1; }
xcode-select -p >/dev/null 2>&1 || { echo "Requires Apple's Command Line Tools: xcode-select --install" >&2; exit 1; }
sdk=$(xcrun --sdk macosx --show-sdk-version 2>/dev/null || echo 0)
(( ${sdk%%.*} >= 26 )) || { echo "Requires Apple's Command Line Tools or Xcode, version 26 or newer (found $sdk): docs/troubleshooting.md" >&2; exit 1; }
mkdir -p bin
target=arm64-apple-macos26.0
# Build to temporary names so a failed build never leaves a stale or half-updated binary behind.
xcrun --sdk macosx swiftc -O -parse-as-library -target "$target" helpers/classify.swift -o bin/classify.tmp
xcrun --sdk macosx swiftc -O -target "$target" helpers/ocr.swift -o bin/ocr.tmp
# The linker already ad-hoc signs arm64 output. Signing again fixes the identifier and turns on the hardened runtime: no injected libraries.
codesign --force --options runtime --sign - --identifier local.cloudtidy.classify bin/classify.tmp
codesign --force --options runtime --sign - --identifier local.cloudtidy.ocr bin/ocr.tmp
mv -f bin/classify.tmp bin/classify
mv -f bin/ocr.tmp bin/ocr
echo 'Built bin/classify and bin/ocr. Next: ./cloudtidy doctor'
