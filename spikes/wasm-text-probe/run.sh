#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../.." && pwd)"
BUILD_DIR="${SCRIPT_DIR}/build"
mkdir -p "${BUILD_DIR}"

echo "=== 1. Blood check, lint, and unit tests ==="
(cd "${REPO_ROOT}" && blood check && blood lint && blood test)

echo ""
echo "=== 2. Compile zero-import wasm32-unknown-unknown cdylib builds ==="
(
  cd "${REPO_ROOT}"
  blood build pkg/web_text_probe --target wasm32-unknown-unknown --emit cdylib --opt 2 -o "${BUILD_DIR}/web_text_probe_opt2.wasm"
  blood build pkg/web_text_probe --target wasm32-unknown-unknown --emit cdylib --opt s -o "${BUILD_DIR}/web_text_probe_opts.wasm"
  blood build pkg/web_text_probe --target wasm32-unknown-unknown --emit cdylib --opt z -o "${BUILD_DIR}/web_text_probe_optz.wasm"
  blood build pkg/web_text_probe --target wasm32-unknown-unknown --emit cdylib --opt s --lto full -o "${BUILD_DIR}/web_text_probe_opts_lto.wasm"
  blood build pkg/web_text_probe --target wasm32-unknown-unknown --emit cdylib --opt z --lto full -o "${BUILD_DIR}/web_text_probe_optz_lto.wasm"
)

if command -v wasm-opt >/dev/null 2>&1; then
  WASMOPT_FLAGS=(--enable-simd --enable-bulk-memory --enable-sign-ext --enable-nontrapping-float-to-int --enable-mutable-globals)
  wasm-opt -Oz "${WASMOPT_FLAGS[@]}" "${BUILD_DIR}/web_text_probe_opts.wasm" -o "${BUILD_DIR}/web_text_probe_opts_wasmopt_Oz.wasm"
  wasm-opt -Oz "${WASMOPT_FLAGS[@]}" "${BUILD_DIR}/web_text_probe_optz_lto.wasm" -o "${BUILD_DIR}/web_text_probe_optz_lto_wasmopt_Oz.wasm"
  cp "${BUILD_DIR}/web_text_probe_optz_lto_wasmopt_Oz.wasm" "${BUILD_DIR}/web_text_probe.wasm"
else
  cp "${BUILD_DIR}/web_text_probe_opts.wasm" "${BUILD_DIR}/web_text_probe.wasm"
fi

echo ""
echo "=== 3. Verify 0 Wasm imports & record exact raw/gzipped sizes ==="
node -e '
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const dir = process.argv[1];
const files = fs.readdirSync(dir).filter(f => f.startsWith("web_text_probe_") && f.endsWith(".wasm")).sort();
for (const f of files) {
  const buf = fs.readFileSync(path.join(dir, f));
  const gz = zlib.gzipSync(buf, { level: 9 });
  const mod = new WebAssembly.Module(buf);
  const imports = WebAssembly.Module.imports(mod);
  if (imports.length !== 0) {
    throw new Error(`${f} has ${imports.length} imports!`);
  }
  console.log(`${f}: raw=${buf.length} bytes, gzip=${gz.length} bytes, imports=0, exports=${WebAssembly.Module.exports(mod).length}`);
}
' "${BUILD_DIR}"

echo ""
echo "=== 4. Install local Playwright dependency (if missing) & run browser test suite ==="
if [ ! -d "${SCRIPT_DIR}/node_modules/playwright-core" ]; then
  (cd "${SCRIPT_DIR}" && npm install --no-audit --no-fund --no-package-lock)
fi

EXTRA_ARGS=()
if [ -n "${SPIKE_JSON_OUT:-}" ]; then
  EXTRA_ARGS+=(--json-out "${SPIKE_JSON_OUT}")
fi

FONT_TEST_ARGS=()
ALLOW_MISSING_FONTS=0
while [ $# -gt 0 ]; do
  if [ "$1" = "--font-dir" ] && [ $# -ge 2 ]; then
    FONT_TEST_ARGS+=(--font-dir "$2")
    EXTRA_ARGS+=(--font-dir "$2")
    shift 2
  elif [ "$1" = "--no-system-fonts" ]; then
    FONT_TEST_ARGS+=(--no-system-fonts)
    EXTRA_ARGS+=(--no-system-fonts)
    shift
  elif [ "$1" = "--allow-missing-fonts" ]; then
    ALLOW_MISSING_FONTS=1
    EXTRA_ARGS+=(--allow-missing-fonts)
    shift
  else
    EXTRA_ARGS+=("$1")
    shift
  fi
done

node "${SCRIPT_DIR}/src/runner.mjs" --wasm "${BUILD_DIR}/web_text_probe.wasm" ${EXTRA_ARGS[@]+"${EXTRA_ARGS[@]}"}

echo ""
echo "=== 5. Run OpenType/TTC font validator negative & positive regression suite ==="
if [ "${ALLOW_MISSING_FONTS}" -eq 1 ]; then
  echo "Skipping full reference-font validator regression suite because --allow-missing-fonts partial smoke-test mode was requested."
else
  node "${SCRIPT_DIR}/src/font_validator_test.mjs" --wasm "${BUILD_DIR}/web_text_probe.wasm" ${FONT_TEST_ARGS[@]+"${FONT_TEST_ARGS[@]}"}
fi
