#!/bin/bash
# Android (API 23, arm64) sysroot without the NDK, a static libc++, and the patched bsnes, all under $SRC (default ~/src/l2).
# The sysroot part is Jack's tools/setup_toolchain.sh (SMBA-Dual-Screen-Mods, GPL-2.0-or-later).
# Needs: clang lld llvm git cmake ninja python3.
set -e
ROOT=$(cd "$(dirname "$0")/.." && pwd)
SRC=${SRC:-$HOME/src/l2}
SYS=$SRC/sysroot
API=23
mkdir -p "$SRC"
[ -d "$SRC/bionic" ] || { git clone -q --depth 1 --filter=blob:none --sparse https://github.com/aosp-mirror/platform_bionic "$SRC/bionic"
  (cd "$SRC/bionic" && git sparse-checkout set --skip-checks libc/include libc/kernel/uapi libc/kernel/android/uapi libc/libc.map.txt libm/libm.map.txt libdl/libdl.map.txt); }
[ -d "$SRC/llvm" ] || { git clone -q --depth 1 --branch llvmorg-18.1.8 --filter=blob:none --sparse https://github.com/llvm/llvm-project "$SRC/llvm"
  (cd "$SRC/llvm" && git sparse-checkout set compiler-rt/lib/builtins libcxx libcxxabi libunwind runtimes cmake llvm/cmake llvm/utils/llvm-lit libc); }
rm -rf "$SYS"; mkdir -p "$SYS/usr/include" "$SYS/usr/lib"
cp -r "$SRC/bionic/libc/include/." "$SYS/usr/include/"
for d in linux asm-generic drm misc mtd rdma scsi sound video xen; do
  [ -d "$SRC/bionic/libc/kernel/uapi/$d" ] && cp -r "$SRC/bionic/libc/kernel/uapi/$d" "$SYS/usr/include/"; done
cp -r "$SRC/bionic/libc/kernel/uapi/asm-arm64/asm" "$SYS/usr/include/asm"
cp -r "$SRC/bionic/libc/kernel/android/uapi/." "$SYS/usr/include/" 2>/dev/null || true
cp -r "$ROOT/tools/include/." "$SYS/usr/include/"
CC="clang --target=aarch64-linux-android$API --sysroot=$SYS"
python3 "$ROOT/tools/mkstubs.py" "$SYS/usr/lib" "$SRC/bionic" "$ROOT/tools/stubs" $API
echo 'void dl_iterate_phdr(void){}' >> "$SYS/usr/lib/libdl.stub.c"    # mkstubs.py skips it (tagged introduced-arm)
for f in "$SYS"/usr/lib/*.stub.c; do n=$(basename "$f" .stub.c)
  $CC -w -shared -nostdlib -fuse-ld=lld -Wl,-soname,$n.so -o "$SYS/usr/lib/$n.so" "$f"; rm "$f"; done
B=$SRC/llvm/compiler-rt/lib/builtins; O=$SRC/builtins; rm -rf "$O"; mkdir -p "$O"
for f in "$B"/*.c "$B"/aarch64/*.c; do
  $CC -O2 -fPIC -I"$B" -c "$f" -o "$O/$(basename "$f" .c).o" 2>/dev/null || true; done
llvm-ar rcs "$SYS/usr/lib/libbuiltins.a" "$O"/*.o
cmake -G Ninja -S "$SRC/llvm/runtimes" -B "$SRC/cxx" -DLLVM_ENABLE_RUNTIMES="libcxx;libcxxabi;libunwind" -DCMAKE_BUILD_TYPE=Release \
  -DCMAKE_SYSTEM_NAME=Linux -DCMAKE_SYSTEM_PROCESSOR=aarch64 -DANDROID=1 -DCMAKE_C_COMPILER=clang -DCMAKE_CXX_COMPILER=clang++ \
  -DCMAKE_C_COMPILER_TARGET=aarch64-linux-android$API -DCMAKE_CXX_COMPILER_TARGET=aarch64-linux-android$API \
  -DCMAKE_ASM_COMPILER_TARGET=aarch64-linux-android$API -DCMAKE_SYSROOT="$SYS" -DCMAKE_TRY_COMPILE_TARGET_TYPE=STATIC_LIBRARY \
  -DCMAKE_POSITION_INDEPENDENT_CODE=ON -DLIBCXX_ENABLE_SHARED=OFF -DLIBCXXABI_ENABLE_SHARED=OFF -DLIBUNWIND_ENABLE_SHARED=OFF \
  -DLIBCXXABI_USE_LLVM_UNWINDER=ON -DLIBCXX_INCLUDE_BENCHMARKS=OFF -DLIBCXX_INCLUDE_TESTS=OFF -DLIBCXXABI_INCLUDE_TESTS=OFF \
  -DLIBCXX_ENABLE_ABI_LINKER_SCRIPT=OFF -DLIBCXX_CXX_ABI=libcxxabi >/dev/null
ninja -C "$SRC/cxx" cxx cxxabi unwind >/dev/null
if [ ! -d "$SRC/bsnes" ]; then
  git clone -q https://github.com/libretro/bsnes "$SRC/bsnes" && git -C "$SRC/bsnes" checkout -q 63ee22f7af8f5d1ada295c2c98fd7bf261fa62a7
  python3 "$ROOT/native/bsnes_patch.py" "$SRC/bsnes"
fi
[ -f "$SRC/android-33/android.jar" ] || { git clone -q --depth 1 --filter=blob:none --sparse https://github.com/Sable/android-platforms "$SRC/android-platforms"
  (cd "$SRC/android-platforms" && git sparse-checkout set android-33); mkdir -p "$SRC/android-33"; cp "$SRC/android-platforms/android-33/android.jar" "$SRC/android-33/"; }
echo "toolchain ready in $SRC"
