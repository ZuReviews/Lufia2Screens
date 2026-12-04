#!/usr/bin/env python3
"""Lufia II Dual's changes to libretro/bsnes (63ee22f7). Run once on a clean checkout: bsnes_patch.py <bsnes dir>."""
import sys
root = sys.argv[1] + "/bsnes/"
def edit(path, old, new):
    s = open(root + path).read()
    assert s.count(old) == 1, (path, old)
    open(root + path, "w").write(s.replace(old, new))

p = root + "target-libretro/libretro.cpp"; s = open(p).read()
a = s.index("RETRO_API void *retro_get_memory_data(unsigned id)")
b = s.index("\n}", s.index("RETRO_API size_t retro_get_memory_size(unsigned id)")) + 2
s = s[:a] + '''/* Lufia II Dual: the app reads WRAM and cartridge RAM straight from the core (see sfc/interface/interface.cpp). */
void *l2_memory(unsigned id, size_t *size);
void l2_save();
extern "C" void l2_audio_flush(void) {
	if(audio_buffer_index) { audio_batch_cb(audio_buffer, audio_buffer_index / 2); audio_buffer_index = 0; }
}
extern "C" void l2_write_save(void) { l2_save(); }

RETRO_API void *retro_get_memory_data(unsigned id)
{
	size_t n; return l2_memory(id, &n);
}

RETRO_API size_t retro_get_memory_size(unsigned id)
{
	size_t n; l2_memory(id, &n); return n;
}''' + s[b:]
open(p, "w").write(s)

q = root + "sfc/interface/interface.cpp"
open(q, "a").write('''
/* Lufia II Dual: libretro memory ids 0 = save RAM, 2 = system RAM, 3 = video RAM; 100 = palette;
 * 101 = a copy of the screen settings (mode, brightness, background addresses), to tell the field from battles */
void *l2_memory(unsigned id, size_t *size) {
  *size = 0;
  if(id == 2) { *size = sizeof(SuperFamicom::cpu.wram); return SuperFamicom::cpu.wram; }
  if(id == 0 && SuperFamicom::cartridge.ram.size()) { *size = SuperFamicom::cartridge.ram.size(); return SuperFamicom::cartridge.ram.data(); }
  /* the fast PPU, which the app turns on, keeps its own copies */
  if(id == 3) { *size = 64 * 1024; return SuperFamicom::ppufast.vram; }
  if(id == 100) { *size = 512; return SuperFamicom::ppufast.cgram; }
  if(id == 101) {
    static uint8 s[16];
    auto &io = SuperFamicom::ppufast.io;
    auto put = [&](int at, uint v) { s[at] = v; s[at + 1] = v >> 8; };
    s[0] = io.bgMode; s[1] = io.displayDisable ? 0 : io.displayBrightness;
    put(2, io.bg1.screenAddress); put(4, io.bg1.tiledataAddress); put(6, io.bg2.screenAddress); put(8, io.bg2.tiledataAddress);
    *size = sizeof(s); return s;
  }
  return nullptr;
}
void l2_save() { SuperFamicom::cartridge.save(); }
/* Lufia II Dual: run the sound processor (and its DSP) n times slower than the console, so that during n-times fast-forward
 * the music keeps its normal tempo and pitch. 1 = normal. */
extern "C" void l2_apu_divider(unsigned n) {
  SuperFamicom::smp.frequency = (uint32)(SuperFamicom::system.apuFrequency() / 12.0 / (n ? n : 1));
}
''')
