#!/usr/bin/env bash
# Reproducible builds of the UZDoom engine for The Forgotten Crypt — every input is pinned in engine/pins.json.
#   WORK=$HOME bash scripts/build-uzdoom.sh                 WebAssembly release (multithreaded: needs COOP/COEP or coi-sw.js)
#   BUILD_TYPE=Debug WORK=$HOME bash scripts/build-uzdoom.sh   WebAssembly debug (output: build-wasm-debug/)
#   TARGET=native WORK=$HOME bash scripts/build-uzdoom.sh     native Linux build (ZMusic, then the engine; output: build-native/)
# Steps needed in this cloud environment, all from public, freely licensed sources:
#   1. Emscripten 3.1.74 (7.x rejects the port's sources)
#   2. SDL2 release-2.32.10 as a local Emscripten port (GitHub archive downloads are refused here; git clone works)
#   3. Linux builds of the lemon / re2c helpers (the port ships Windows .exe files)
#   4. Freedoom 0.13.0 IWADs in web/assets/ (bundled into uzdoom.data; checksums verified)
#   5. our patches from engine/patches (applied idempotently)
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
pin() { python3 -c "import json,sys;d=json.load(open('$HERE/engine/pins.json'));print(eval('d'+sys.argv[1]))" "$1"; }
WORK="${WORK:-$HOME}"; TARGET="${TARGET:-wasm}"; BUILD_TYPE="${BUILD_TYPE:-Release}"
PORT="$WORK/uzdoom-wasm"; EMSDK_DIR="$WORK/emsdk"; SDL="$WORK/SDL2-src"
PORT_COMMIT=$(pin "['uzdoomWasm']['commit']")

if [ ! -d "$PORT/.git" ]; then git clone https://github.com/abootnet/uzdoom-wasm "$PORT"; fi
if [ "$(git -C "$PORT" rev-parse HEAD)" != "$PORT_COMMIT" ]; then
  git -C "$PORT" fetch --depth 1 origin "$PORT_COMMIT" 2>/dev/null || true
  git -C "$PORT" checkout -q "$PORT_COMMIT"
fi
for p in "$HERE"/engine/patches/*.patch; do
  if git -C "$PORT" apply --reverse --check "$p" 2>/dev/null; then echo "patch already applied: $(basename "$p")"
  else git -C "$PORT" apply "$p" && echo "applied $(basename "$p")"; fi
done

if [ "$TARGET" = native ]; then
  ZM_SRC="$WORK/zmusic-src"; ZM="$WORK/zmusic-install"; ZM_COMMIT=$(pin "['zmusic']['commit']")
  if [ ! -f "$ZM/lib/libzmusic.so" ]; then
    [ -d "$ZM_SRC/.git" ] || git clone https://github.com/ZDoom/ZMusic.git "$ZM_SRC"
    git -C "$ZM_SRC" fetch -q --depth 1 origin "$ZM_COMMIT" 2>/dev/null || true; git -C "$ZM_SRC" checkout -q "$ZM_COMMIT"
    cmake -S "$ZM_SRC" -B "$ZM_SRC/build" -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="$ZM" >/dev/null
    ninja -C "$ZM_SRC/build" install
  fi
  cmake -S "$PORT" -B "$PORT/build-native" -G Ninja -DCMAKE_BUILD_TYPE="$BUILD_TYPE" -DNO_GTK=ON -DCMAKE_PREFIX_PATH="$ZM"
  ninja -C "$PORT/build-native" -j"${JOBS:-2}"
  [ -x "$PORT/build-native/uzdoom" ] || { echo "native build produced no uzdoom binary"; exit 1; }
  echo "Native engine: $PORT/build-native/uzdoom  (run with LD_LIBRARY_PATH=$ZM/lib; validate content: npm run crypt -- test native)"
  exit 0
fi

EMSDK_COMMIT=$(pin "['emsdk']['commit']"); EMSDK_VER=$(pin "['emsdk']['sdk']")
SDL_TAG=$(pin "['sdl2']['tag']"); SDL_COMMIT=$(pin "['sdl2']['commit']")
if [ ! -d "$EMSDK_DIR/.git" ]; then git clone https://github.com/emscripten-core/emsdk.git "$EMSDK_DIR"; fi
git -C "$EMSDK_DIR" fetch -q origin "$EMSDK_COMMIT" 2>/dev/null || true; git -C "$EMSDK_DIR" checkout -q "$EMSDK_COMMIT" 2>/dev/null || true
(cd "$EMSDK_DIR" && ./emsdk install "$EMSDK_VER" && ./emsdk activate "$EMSDK_VER")
if [ ! -d "$SDL/.git" ]; then git clone --depth 1 --branch "$SDL_TAG" https://github.com/libsdl-org/SDL.git "$SDL"; fi
[ "$(git -C "$SDL" rev-parse HEAD)" = "$SDL_COMMIT" ] || { echo "SDL commit mismatch"; exit 1; }
for t in lemon re2c; do
  if [ ! -x "$WORK/uz-native/$t/$t" ]; then cmake "$PORT/tools/$t" -B "$WORK/uz-native/$t" -G Ninja >/dev/null && ninja -C "$WORK/uz-native/$t"; fi
  cp "$WORK/uz-native/$t/$t" "$PORT/tools-native/$t/$t.exe" && chmod +x "$PORT/tools-native/$t/$t.exe"
done
if [ ! -f "$PORT/web/assets/freedoom2.wad" ]; then
  mkdir -p "$PORT/web/assets" && curl -fsSL -o "$WORK/freedoom.zip" "$(pin "['freedoom']['url']")"
  echo "$(pin "['freedoom']['zipSha256']")  $WORK/freedoom.zip" | sha256sum -c -
  unzip -j -o "$WORK/freedoom.zip" freedoom-0.13.0/freedoom1.wad freedoom-0.13.0/freedoom2.wad -d "$PORT/web/assets"
fi
echo "$(pin "['freedoom']['freedoom2Sha256']")  $PORT/web/assets/freedoom2.wad" | sha256sum -c -
source "$EMSDK_DIR/emsdk_env.sh"
OUTDIR="$PORT/build-wasm"
if [ "$BUILD_TYPE" = Debug ]; then
  # the port's script builds into build-wasm/; keep the release output and move the debug build aside
  [ -d "$OUTDIR" ] && mv "$OUTDIR" "$OUTDIR.release-keep"
  EMCC_LOCAL_PORTS="sdl2=$SDL" EMSDK="$EMSDK_DIR" CMAKE_BUILD_TYPE=Debug BUILD_TYPE=Debug bash "$PORT/build-wasm.sh"
  rm -rf "$PORT/build-wasm-debug"; mv "$OUTDIR" "$PORT/build-wasm-debug"
  [ -d "$OUTDIR.release-keep" ] && mv "$OUTDIR.release-keep" "$OUTDIR"
  OUTDIR="$PORT/build-wasm-debug"
else
  EMCC_LOCAL_PORTS="sdl2=$SDL" EMSDK="$EMSDK_DIR" bash "$PORT/build-wasm.sh"
fi
# artifact validation
for f in uzdoom.js uzdoom.wasm uzdoom.data; do [ -s "$OUTDIR/$f" ] || { echo "missing $f"; exit 1; }; done
head -c 4 "$OUTDIR/uzdoom.wasm" | od -An -c | grep -q 'a   s   m' || { echo "uzdoom.wasm is not WebAssembly"; exit 1; }
sha256sum "$OUTDIR/uzdoom.wasm" "$OUTDIR/uzdoom.js" "$OUTDIR/uzdoom.data" | tee "$OUTDIR/SHA256SUMS"
echo "Engine built in $OUTDIR. Next: npm run crypt -- build web (stages it into public/engine with engine-meta.json)"
