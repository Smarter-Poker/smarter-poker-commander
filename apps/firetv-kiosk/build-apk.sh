#!/usr/bin/env bash
# ==============================================================================
# Deterministic Build Script: Smarter.Poker Commander Fire TV Kiosk APK
#
# Compiles apps/firetv-kiosk/ directly with the Android SDK (aapt2, d8,
# zipalign, apksigner) and javac --release 11 with zero Gradle/network downloads.
# Outputs verified signed APK to public/downloads/commander-tv-kiosk.apk.
#
# Signing key is NEVER committed to git: supply COMMANDER_APK_KEYSTORE +
# COMMANDER_APK_KEYSTORE_PASS + COMMANDER_APK_KEY_ALIAS for release builds,
# explicit --developer builds may use an ephemeral key outside public/.
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
source "${SCRIPT_DIR}/signing-policy.sh"
DEVELOPER_BUILD=0
if [[ "${1:-}" == "--developer" ]]; then DEVELOPER_BUILD=1; shift; fi
if [[ "$#" -gt 1 ]]; then echo "Usage: build-apk.sh [--developer] [output.apk]" >&2; exit 1; fi
OUT_APK="${1:-${REPO_ROOT}/public/downloads/commander-tv-kiosk.apk}"
validate_signing_inputs

ANDROID_SDK_ROOT="${ANDROID_SDK_ROOT:-${ANDROID_HOME:-${HOME}/Library/Android/sdk}}"
if [[ ! -d "${ANDROID_SDK_ROOT}" ]]; then
  echo "Error: Android SDK not found at ${ANDROID_SDK_ROOT}." >&2
  exit 1
fi

BUILD_TOOLS_DIR="$(ls -d "${ANDROID_SDK_ROOT}"/build-tools/* 2>/dev/null | sort -V | tail -n 1 || true)"
PLATFORM_DIR="$(ls -d "${ANDROID_SDK_ROOT}"/platforms/android-* 2>/dev/null | sort -V | tail -n 1 || true)"
if [[ -z "${BUILD_TOOLS_DIR}" || -z "${PLATFORM_DIR}" ]]; then
  echo "Error: Android build-tools or platform android.jar missing under ${ANDROID_SDK_ROOT}." >&2
  exit 1
fi

ANDROID_JAR="${PLATFORM_DIR}/android.jar"
AAPT2="${BUILD_TOOLS_DIR}/aapt2"
D8="${BUILD_TOOLS_DIR}/d8"
ZIPALIGN="${BUILD_TOOLS_DIR}/zipalign"
APKSIGNER="${BUILD_TOOLS_DIR}/apksigner"

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/commander-firetv-apk.XXXXXX")"
trap 'rm -rf "${WORK_DIR}"' EXIT

mkdir -p "${WORK_DIR}/res-flat" "${WORK_DIR}/gen" "${WORK_DIR}/classes" "${WORK_DIR}/dex"

echo "==> Using SDK: ${PLATFORM_DIR} + ${BUILD_TOOLS_DIR}"
echo "==> 1/5 Compiling Android resources (aapt2)"
"${AAPT2}" compile --dir "${SCRIPT_DIR}/res" -o "${WORK_DIR}/resources.zip"
"${AAPT2}" link \
  -I "${ANDROID_JAR}" \
  --manifest "${SCRIPT_DIR}/AndroidManifest.xml" \
  --java "${WORK_DIR}/gen" \
  -o "${WORK_DIR}/base-unsigned.apk" \
  "${WORK_DIR}/resources.zip"

echo "==> 2/5 Compiling Java sources (javac --release 11)"
find "${SCRIPT_DIR}/src" "${WORK_DIR}/gen" -name "*.java" > "${WORK_DIR}/sources.txt"
javac --release 11 \
  -classpath "${ANDROID_JAR}" \
  -d "${WORK_DIR}/classes" \
  @"${WORK_DIR}/sources.txt"

echo "==> 3/5 Converting bytecode to DEX (d8 --min-api 22)"
CLASS_FILES=()
while IFS= read -r f; do
  CLASS_FILES+=("$f")
done < <(find "${WORK_DIR}/classes" -name "*.class")
"${D8}" \
  --min-api 22 \
  --lib "${ANDROID_JAR}" \
  --output "${WORK_DIR}/dex" \
  "${CLASS_FILES[@]}"

echo "==> 4/5 Packaging and aligning APK (zip + zipalign)"
cp "${WORK_DIR}/base-unsigned.apk" "${WORK_DIR}/packaged.apk"
(cd "${WORK_DIR}/dex" && zip -q -u "${WORK_DIR}/packaged.apk" classes.dex)
"${ZIPALIGN}" -f -p 4 "${WORK_DIR}/packaged.apk" "${WORK_DIR}/aligned.apk"

KEYSTORE="${COMMANDER_APK_KEYSTORE:-}"
KEYSTORE_PASS="${COMMANDER_APK_KEYSTORE_PASS:-}"
KEY_ALIAS="${COMMANDER_APK_KEY_ALIAS:-}"

if [[ "$DEVELOPER_BUILD" -eq 1 && -z "${KEYSTORE}" ]]; then
  KEYSTORE_PASS="developer-only"
  KEY_ALIAS="commandertv-development"
  KEYSTORE="${WORK_DIR}/ephemeral-kiosk.jks"
  export COMMANDER_SIGNING_PASSWORD="$KEYSTORE_PASS"
  keytool -genkeypair -v \
    -keystore "${KEYSTORE}" \
    -storepass:env COMMANDER_SIGNING_PASSWORD \
    -keypass:env COMMANDER_SIGNING_PASSWORD \
    -alias "${KEY_ALIAS}" \
    -keyalg RSA -keysize 2048 -validity 3650 \
    -dname "CN=Smarter.Poker Commander TV, OU=Club Commander, O=Smarter.Poker, C=US" \
    >/dev/null 2>&1
fi

echo "==> 5/5 Signing and verifying APK (apksigner)"
export COMMANDER_SIGNING_PASSWORD="$KEYSTORE_PASS"
"${APKSIGNER}" sign \
  --v4-signing-enabled false \
  --ks "${KEYSTORE}" \
  --ks-pass env:COMMANDER_SIGNING_PASSWORD \
  --key-pass env:COMMANDER_SIGNING_PASSWORD \
  --ks-key-alias "${KEY_ALIAS}" \
  --out "${WORK_DIR}/candidate.apk" \
  "${WORK_DIR}/aligned.apk"

"${APKSIGNER}" verify --verbose "${WORK_DIR}/candidate.apk"
if [[ "$DEVELOPER_BUILD" -eq 0 ]]; then
  verify_release_identity "${WORK_DIR}/candidate.apk"
fi
"${AAPT2}" dump badging "${WORK_DIR}/candidate.apk" | sed -n '1,12p'
mkdir -p "$(dirname "${OUT_APK}")"
# A same-directory temporary makes replacement atomic on the destination volume.
PUBLISH_TMP="$(mktemp "${OUT_APK}.pending.XXXXXX")"
trap 'rm -rf "${WORK_DIR}"; rm -f "${PUBLISH_TMP:-}"' EXIT
cp "${WORK_DIR}/candidate.apk" "$PUBLISH_TMP"
chmod 0644 "$PUBLISH_TMP"
mv -f "$PUBLISH_TMP" "$OUT_APK"
ls -lh "${OUT_APK}"
echo "==> Built verified Fire TV Kiosk APK: ${OUT_APK}"
