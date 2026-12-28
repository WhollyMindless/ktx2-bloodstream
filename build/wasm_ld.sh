#!/bin/sh
set -e
if [ -z "${EMSCRIPTEN_LLVM:-}" ]; then
    LLVM="$(em-config LLVM_ROOT)"
else
    LLVM="$EMSCRIPTEN_LLVM"
fi
if [ -z "${EMSCRIPTEN_SYSROOT:-}" ]; then
    SYSROOT="$(em-config CACHE)/sysroot/lib/wasm32-emscripten"
else
    SYSROOT="$EMSCRIPTEN_SYSROOT"
fi
ROOT=$(cd "$(dirname "$0")/.." && pwd)
STAGE="$ROOT/lib/wasm/staged"
mkdir -p "$STAGE"
cp -f "$SYSROOT/libc++-noexcept.a" "$STAGE/libc++.a"
exec "$LLVM/wasm-ld" -L"$STAGE" -L"$SYSROOT" "$@" \
    "$ROOT/lib/wasm/libktx2.a" \
    "$STAGE/libc++.a" \
    "$SYSROOT/libc.a" \
    "$SYSROOT/libdlmalloc.a" \
    "$SYSROOT/libclang_rt.builtins.a" \
    --allow-undefined \
    --allow-multiple-definition
