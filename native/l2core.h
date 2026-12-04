#pragma once
#include <stdint.h>
#include <stddef.h>
/* l2core.c - minimal libretro frontend around the statically linked bsnes core. Shared by the Android JNI layer (l2jni.c)
 * and the desktop test driver (tests/native_test.c). */
#define L2_MAX_W 512
#define L2_MAX_H 480
void l2_log(const char *msg);                     /* provided by the frontend */
int l2_init(const char *sysdir, const char *savedir);
int l2_load(const char *path);                    /* the battery save is <savedir>/<rom name>.srm */
void l2_unload(void);
void l2_set_pad(unsigned bits);                   /* RETRO_DEVICE_ID_JOYPAD_* bits */
void l2_run(void);
void l2_set_music_divider(unsigned n);            /* sound chips run n times slower (for music during n-times fast-forward) */
void l2_write(uint32_t off, const uint8_t *in, size_t n);   /* work RAM, once (cheat actions) */
const uint16_t *l2_frame(int *w, int *h, int *fresh);   /* RGB565 */
int l2_audio(int16_t *out, int max);              /* interleaved stereo samples */
double l2_fps(void);
double l2_rate(void);
/* work RAM, 0 - 1FFFF (SNES 7E0000 - 7FFFFF) */
void l2_read(uint32_t off, uint8_t *out, size_t n);
/* video RAM (0 - FFFF) followed by the palette (10000 - 101FF) and 16 bytes of screen settings (10200), for the map */
#define L2_VIDEO_SIZE 0x10210
void l2_read_video(uint8_t *out);
/* cartridge save RAM from off; returns the bytes copied */
uint32_t l2_read_sram(uint32_t off, uint8_t *out, uint32_t n);
/* Cheat codes in use, replacing any before: Action Replay (8 hex digits) or Game Genie (XXXX-XXXX), separated by spaces.
 * Work-RAM codes (7E/7F) are written after every frame; the rest patch the ROM held in memory. "" turns everything off. */
void l2_set_cheats(const char *codes);
int l2_save_flush(void);                          /* 1 written, 0 unchanged */
size_t l2_state_size(void);
int l2_state_save(void *buf, size_t n);
int l2_state_load(const void *buf, size_t n);
