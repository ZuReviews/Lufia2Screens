# Lufia II Dual (aka Zufia 2)

A dual-screen companion for **Lufia II: Rise of the Sinistrals** (SNES, USA, CRC32 `20F2AC29`), aimed at the AYN Thor.
The game runs in a built-in emulator on the top screen; the lower screen shows a live companion page.
Nothing from the game ships: the player picks their own ROM, and names and map graphics are read from it while it runs.

**Test build 0.5.** Reported working on an AYN Thor.

## Lower screen
- **MAP**: the current area, or the world map, drawn from the game's own graphics, with position and trail. ROOM / FLOOR / FOLLOW views,
  fog of war (on by default), and tappable markers for exits, chests and characters. Chest contents need a second tap.
- **PARTY**: level, HP, MP, EXP, stats, gear, spells, gold and inventory.
- **GUIDE**: spoiler-light notes for the area you are in, chest progress, general tips. Boss notes come from player guides and are unverified.
- **BATTLE**: each enemy's HP, MP and weaknesses; tap for stats, EXP, gold and drop. Opens by itself in fights and returns to the map afterwards (can be turned off).
- **STATES** (8 slots, each with a picture), **FF** (2x/3x/4x/6x, L3 toggles; music keeps its normal speed unless turned off).
- Settings: RetroAchievements (softcore), cheats, screen filter, FF speed, font (including the game's own, read from the ROM),
  side bars, button mapping, change ROM, debug.
- Cheats: codes, plus HEAL PARTY, MAX STATS and an item giver. Any of them switches achievements off until the app is
  restarted with all codes off; loading a state saved while cheating does the same.

Defeated monsters: no flag for them is known, so when party EXP rises the marker next to you is dropped until you leave the area.
Ancient Cave is untested. RetroAchievements and the ROM-patch cheats are untested; the max-gold code is confirmed in the harness.

## Memory used (work-RAM offsets)
`0A80` party, `0A8A` gold, `0A8D` bag, `0BAD` characters (0xBE each), `093B` opened-chest bits, `05AC` location (0 = world map), `11E8`/`11EA` world position in pixels, `7F:4000` world blocks (128x128 u16), `06BA`/`06E2` player tile, `05A4`/`05A6` camera. Bank 7F: `+00` layer count, `+08` width, `+09` height, layer 0 from
`+0A` (u16 per tile, layers 4 bytes apart), 8-byte tile table (TL, BL, TR, BR) 0x10 after the last layer.

## Battle, font and music facts
Six enemy records at `161B` (0xBE each): name +0, HP +17, MP +19, max HP +37, max MP +39, ATK +41, DEF +43, AGI +47, INT +49,
GUT +51, MGR +53, ROM record pointer +69, id +80. Monster table: ROM `0xB05C0`, 224 relative u16 pointers. Weaknesses are
`42 <type> 00` entries in a monster's defence script; types 6, 7, 9-11, 13, 14 and 17 are not identified.
Font: ROM `0xF8500 + 16*ASCII`, 8x8 2bpp, colour 3. FF music: only the SPC700/DSP clock is divided by the FF factor.
Base stats for the max-stats action: character struct +0x51 (HP, MP, STR, AGL, INT, GUT, MGR).

## Build
```
tools/setup_toolchain.sh                     # once: sysroot and C++ runtime, no NDK
python3 native/bsnes_patch.py <clean bsnes>  # libretro/bsnes commit 63ee22f7
tools/build_native.sh android
tools/build_apk.sh
```
**Updates:** the signing key is `tools/lufia2dual.keystore` (+ `.pass`). It is in the private source zip and git-ignored, so each new
version installs over the last. Don't share that zip publicly. Bump `VERSION` in `LinkActivity.java` for each release.
`build_native.sh` reuses its copy of bsnes: delete `out/` after changing the patch.

## Credits and licence
Licensed **GPL-3.0-or-later** (see `LICENSE`), because bsnes is GPLv3.
The app shell (ROM picker, WebView page, emulator thread, audio, second-screen window, build scripts) is adapted from
[SMBA-Dual-Screen-Mods](https://github.com/Nihilspire/SMBA-Dual-Screen-Mods) by Jack (Nihilspire), GPL-2.0-or-later, used with his
permission. **Playtester: Jack.**
Emulation is **bsnes** (GPLv3, github.com/libretro/bsnes). Also LLVM libc++, libc++abi, libunwind and compiler-rt builtins
(Apache-2.0 with LLVM exception). **rcheevos** (MIT, RetroAchievements; licence in `native/rcheevos/LICENSE`).
Fonts: Pixelify Sans, Lora and Belleza (SIL OFL 1.1), and a digits-only subset of Roboto (Apache-2.0).
Cheat codes are community Pro Action Replay codes as collected in the libretro cheat database.
Chest and map data layouts were worked out with help from the facts documented in the terrorwave project; no code was copied.
Fan-made, not affiliated with Nintendo, Natsume, Taito or Square Enix. The launcher icon is original.
