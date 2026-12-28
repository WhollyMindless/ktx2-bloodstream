#!/bin/sh
set -e
ROOT=$(cd "$(dirname "$0")" && pwd)
VENDOR="$ROOT/vendor/basis_universal"
if [ -z "${LLVM_AR:-}" ]; then
    LLVM_AR="$(em-config LLVM_ROOT)/llvm-ar"
fi
INC="-I$VENDOR -I$VENDOR/encoder -I$VENDOR/transcoder"
PREFIX="-ffile-prefix-map=$ROOT=."
FLAGS="-O2 $PREFIX -std=c++17 -fno-exceptions -fno-rtti -DBASISD_SUPPORT_KTX2_ZSTD=1"
OBJ="$ROOT/lib/wasm_obj"
rm -rf "$OBJ"; mkdir -p "$OBJ"
emcc -O2 $PREFIX -c "$VENDOR/zstd/zstd.c" -o "$OBJ/zstd_zstd.o"
em++ $FLAGS $INC -c "$VENDOR/transcoder/basisu_transcoder.cpp" -o "$OBJ/transcoder_basisu_transcoder.o"
em++ $FLAGS $INC -c "$ROOT/csrc/ktx2tc_c.cpp" -o "$OBJ/ktx2tc_c.o"
mkdir -p "$ROOT/lib/wasm"
rm -f "$ROOT/lib/wasm/libktx2.a"
"$LLVM_AR" rcs "$ROOT/lib/wasm/libktx2.a" "$OBJ"/*.o
echo "built lib/wasm/libktx2.a"
ls -la "$ROOT/lib/wasm/libktx2.a"
