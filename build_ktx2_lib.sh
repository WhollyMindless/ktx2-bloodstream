#!/bin/sh
set -e
ROOT=$(cd "$(dirname "$0")" && pwd)
VENDOR="$ROOT/vendor/basis_universal"
CXX="clang++ -std=c++17 -O2 -fno-exceptions -fno-rtti -DBASISD_SUPPORT_KTX2_ZSTD=1"
CC="clang -O2"
INC="-I$VENDOR -I$VENDOR/encoder -I$VENDOR/transcoder"
OBJ="$ROOT/lib/enc"
rm -rf "$OBJ"; mkdir -p "$OBJ"

$CC -c "$VENDOR/zstd/zstd.c" -o "$OBJ/zstd_zstd.o"

SRCS="transcoder/basisu_transcoder.cpp"

cd "$VENDOR"
n=0
for s in $SRCS; do
    o="$OBJ/$(echo "$s" | tr '/' '_' | sed 's/\.cpp$/.o/')"
    $CXX $INC -c "$s" -o "$o" || { echo "FAILED: $s"; exit 1; }
    n=$((n+1))
done
echo "compiled $n library sources"

$CXX $INC -c "$ROOT/csrc/ktx2tc_c.cpp"  -o "$OBJ/ktx2tc_c.o"

cd "$ROOT"
rm -f lib/libktx2.a
ar rcs lib/libktx2.a "$OBJ"/*.o
echo "built lib/libktx2.a"
ls -la lib/libktx2.a
echo "=== exported wrapper symbols ==="
nm lib/libktx2.a 2>/dev/null | grep -E " T _ktx2tc" || true
