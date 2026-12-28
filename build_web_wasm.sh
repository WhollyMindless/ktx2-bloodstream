#!/bin/sh
set -e
ROOT=$(cd "$(dirname "$0")" && pwd)
if [ -z "${EMSCRIPTEN_LLVM:-}" ]; then
    LLVM="$(em-config LLVM_ROOT)"
else
    LLVM="$EMSCRIPTEN_LLVM"
fi
BLOOD="${BLOOD:-blood}"
"$ROOT/build_ktx2_wasm.sh"
cd "$ROOT"
BLOOD_CC=$LLVM/clang BLOOD_WASM_LD="$ROOT/build/wasm_ld.sh" \
    "$BLOOD" build ktx2web.main --target wasm32-unknown-unknown --emit cdylib -o bench/ktx2web.wasm
echo "built bench/ktx2web.wasm"
ls -la bench/ktx2web.wasm
