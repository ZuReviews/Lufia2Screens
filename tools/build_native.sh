#!/bin/bash
# build_native.sh android|host : bsnes objects (built in a copy of the patched checkout) + the app's glue.
set -e
ROOT=$(cd "$(dirname "$0")/.." && pwd)
SRC=${SRC:-$HOME/src/l2}
T=${1:-android}; O=$ROOT/out/$T; mkdir -p "$O"
[ -d "$O/bsnes" ] || cp -r "$SRC/bsnes" "$O/bsnes"
J=$(nproc)
if [ "$T" = android ]; then
  SYS=$SRC/sysroot; C=$SRC/cxx; X="--target=aarch64-linux-android23 --sysroot=$SYS"
  CC="clang $X"; CXX="clang++ $X -nostdinc++ -isystem $C/include/c++/v1"
else
  CC=clang; CXX=clang++
fi
# build the core's objects only; the link below is ours
make -C "$O/bsnes" -j"$J" platform=unix IS_X86=0 CC="$CC" CXX="$CXX" TARGET=core.so LD=true >/dev/null 2>"$O/core.log" || { tail -30 "$O/core.log"; exit 1; }
OBJS=$(find "$O/bsnes" -name '*.o')
H=$(dirname "$(find "$O/bsnes/bsnes" -name libretro.h | head -1)")
if [ "$T" = android ]; then
  for f in l2core l2jni; do $CC -O2 -fPIC -fvisibility=hidden -Wall -I"$H" -c "$ROOT/native/$f.c" -o "$O/$f.o"; done
  # RetroAchievements: rcheevos and the glue that feeds it from the core
  RC=$ROOT/native/rcheevos; mkdir -p "$O/rc"; RCOBJS=
  for f in "$ROOT/native/ra.c" $RC/src/api/rc_api_{common,info,runtime,user}.c \
           $RC/src/client/rc_client{,_async,_do_frame,_external,_game,_info,_load,_server,_user,_raintegration}.c \
           $RC/src/hash/{rc_hash,rc_hash_rom,rc_hash_disc,rc_hash_zip,rc_hash_encrypted,rc_cdreader,aes}.c \
           $RC/src/runtime/rc_{alloc,condition,condset,consoleinfo,format,lboard,memref,operand,richpresence,runtime,runtime_progress,trigger,typed_value,value}.c \
           $RC/src/util/{md5,rc_compat,rc_util,rc_version}.c; do
    [ -f "$f" ] || continue
    o="$O/rc/$(basename "${f%.c}").o"; RCOBJS="$RCOBJS $o"
    $CC -O2 -fPIC -fvisibility=hidden -w -DRC_CLIENT_SUPPORTS_HASH -DRC_NO_THREADS -DRC_HASH_NO_DISC -DRC_HASH_NO_ENCRYPTED \
      -I"$RC/include" -I"$RC/src" -I"$ROOT/native" -c "$f" -o "$o"
  done
  $CC -shared -nostdlib -fuse-ld=lld -Wl,--no-dependent-libraries -Wl,--no-undefined -Wl,--version-script="$ROOT/native/jni.map" \
    -Wl,-soname,libl2dual.so -Wl,-z,max-page-size=16384 -Wl,-s "$O/l2core.o" "$O/l2jni.o" $RCOBJS $OBJS \
    "$C/lib/libc++.a" "$C/lib/libc++abi.a" "$C/lib/libunwind.a" -L"$SYS/usr/lib" -lbuiltins -llog -lm -ldl -lc -o "$O/libl2dual.so"
else
  $CC -O2 -g -Wall -I"$H" -I"$ROOT/native" -c "$ROOT/native/l2core.c" -o "$O/l2core.o"
  $CC -O2 -g -I"$ROOT/native" -c "$ROOT/tests/native_test.c" -o "$O/native_test.o"
  $CXX "$O/native_test.o" "$O/l2core.o" $OBJS -lpthread -ldl -lm -o "$O/native_test"
fi
echo "native ($T) ok"
