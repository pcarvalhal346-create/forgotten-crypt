The Forgotten Crypt — engine source and licences (GPL-3.0-or-later)

The game runs on UZDoom 4.14.3, compiled to WebAssembly from the abootnet/uzdoom-wasm port.
Corresponding source:
  engine   https://github.com/abootnet/uzdoom-wasm  commit 5c2f1e155e3febe4cb7d1694d8b44bfa450df81e
  patches  0001-native-build-zipdir-target.patch, 0002-web-virtual-axes-export.patch (in this folder)
  build    build-uzdoom.sh + pins.json (in this folder): Emscripten 3.1.74, SDL2 release-2.32.10, Freedoom 0.13.0
  game     the ZScript, MAPINFO and other game sources are inside game/forgotten-crypt.pk3 (a zip archive)
Licence of the engine: UZDOOM-LICENSE.txt (GPL-3.0). Game art and sound licences: assets/retro/licenses/,
assets/licenses/, assets/oga/dark-fantasy-items/LICENSE.txt. Freedoom IWAD: BSD-3-Clause.
