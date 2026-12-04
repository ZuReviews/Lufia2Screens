package com.zureviews.lufia2dual;

import android.graphics.Bitmap;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.concurrent.ConcurrentLinkedQueue;

/**
 * The emulator thread: one emulated frame per display refresh (or an accumulator on screens that aren't a multiple of 60.1 Hz),
 * audio resampled to follow (AudioOut), the picture handed to GameView. After Super Mario Advance Dual's Emu (Jack,
 * github.com/Nihilspire/SMBA-Dual-Screen-Mods, GPL-2.0-or-later; credit: "playtester").
 */
final class Emu extends Thread {
    interface Host { void osd(String s); }
    volatile int fastRuns = 4;                       // frames per refresh while fast-forwarding (a setting)

    volatile String cheats = "";                      // switched-on codes, applied once the game is loaded
    private static boolean inited;
    private final GameView view;
    private final Host host;
    private final String romPath, sysDir, saveDir, stateDir;
    final VSync vsync = new VSync();
    volatile int keyBits, axisBits;
    volatile boolean fast, paused = true, quit, started, audioOn = true, ffMusic = true;
    /** A cheat has been used since this game was started: achievements stay off until it is started again. */
    volatile boolean cheated;
    volatile String error = "";
    volatile long frames;
    private final Object pauseLock = new Object();
    private final ConcurrentLinkedQueue<Runnable> jobs = new ConcurrentLinkedQueue<Runnable>();
    private final Bitmap[] bufs = new Bitmap[3];
    private int bufIdx, fw, fh;
    /** Work RAM as of the last snapshot (every 8 frames). */
    final byte[] ram = new byte[0x20000];
    /** Video RAM and palette, taken at the same moment. */
    final byte[] video = new byte[0x10210];
    private long snapAt = -100;
    private final ByteBuffer px = ByteBuffer.allocateDirect(512 * 480 * 2).order(ByteOrder.nativeOrder());
    private final short[] samples = new short[16384];
    private AudioOut audio;

    Emu(GameView v, Host h, String rom, String sys, String save, String states) {
        super("emu");
        view = v; host = h; romPath = rom; sysDir = sys; saveDir = save; stateDir = states;
    }

    void setPaused(boolean p) {
        paused = p;
        if (p) vsync.stop(); else vsync.start();
        AudioOut a = audio;
        if (a != null) { if (p) a.pause(); else { a.resync(); a.play(); } }
        synchronized (pauseLock) { pauseLock.notifyAll(); }
    }
    void quit() { quit = true; setPaused(true); }

    /** Runs r on this thread between frames. */
    void post(Runnable r) { jobs.add(r); synchronized (pauseLock) { pauseLock.notifyAll(); } }
    void saveState(final int slot) {
        post(new Runnable() { public void run() {
            new java.io.File(stateDir).mkdirs();
            boolean ok = Native.stateSave(stateDir + "/slot" + slot + ".state") == 0;
            if (ok) { savePicture(slot); mark(slot, cheated); }
            host.osd(ok ? "STATE " + slot + " SAVED" : "SAVE FAILED");
        } });
    }
    /** The picture on screen, kept beside the state for the slot list. Runs on this thread, so no new frame lands meanwhile. */
    private void savePicture(int slot) {
        java.io.File f = new java.io.File(stateDir, "slot" + slot + ".png");
        f.delete();
        Bitmap b;
        synchronized (view.lock) { b = view.frame; }
        if (b == null) return;
        try {
            java.io.FileOutputStream out = new java.io.FileOutputStream(f);
            try { Bitmap.createScaledBitmap(b, 256, 224, false).compress(Bitmap.CompressFormat.PNG, 100, out); }
            finally { out.close(); }
        } catch (Exception e) { f.delete(); }
    }
    /** Remembers that a state was made after cheating, so loading it later keeps achievements off. */
    private void mark(int slot, boolean on) {
        java.io.File f = new java.io.File(stateDir, "slot" + slot + ".cheated");
        try { if (on) f.createNewFile(); else f.delete(); } catch (Exception ignored) { }
    }
    private void taint() {
        cheated = true;
        try { Native.raBlock(true); } catch (Throwable ignored) { }
    }
    /** One-shot writes into work RAM (the cheat menu's heal, max and item actions). */
    void poke(final int[] offs, final byte[][] data) {
        post(new Runnable() { public void run() {
            taint();
            for (int i = 0; i < offs.length; i++) Native.write(offs[i], data[i]);
            snapAt = -100;
            synchronized (ram) { Native.read(0, ram, ram.length); }
        } });
    }
    void loadState(final int slot) {
        post(new Runnable() { public void run() {
            boolean ok = Native.stateLoad(stateDir + "/slot" + slot + ".state") == 0;
            if (ok) {
                if (new java.io.File(stateDir, "slot" + slot + ".cheated").exists()) taint();
                try { Native.raReset(); } catch (Throwable ignored) { }
            }
            host.osd(ok ? "STATE " + slot + " LOADED" : "NO STATE " + slot);
        } });
    }
    void setCheats(final String codes) {
        cheats = codes;
        post(new Runnable() { public void run() { if (!codes.isEmpty()) taint(); Native.setCheats(codes); } });
    }
    void flush() { post(new Runnable() { public void run() { Native.saveFlush(); } }); }

    @Override public void run() {
        try {
            if (!inited) { if (Native.init(sysDir, saveDir) != 0) { error = "core init failed"; return; } inited = true; }
            int r = Native.load(romPath);
            if (r != 0) { error = "load failed (" + r + ")"; return; }
            double rate = Native.rate();
            audio = new AudioOut((int) Math.round(rate > 0 ? rate : 48000));
            if (!paused) audio.play();
            try { Native.raBlock(false); } catch (Throwable ignored) { }
            if (!cheats.isEmpty()) taint();
            Native.setCheats(cheats);
            try { Native.raLoadGame(romPath); } catch (Throwable ignored) { }
            started = true;
            loop();
        } catch (Throwable t) {
            error = String.valueOf(t);
        } finally {
            started = false;
            try { Native.raUnload(); Native.saveFlush(); Native.setCheats(""); Native.unload(); } catch (Throwable ignored) { }
            if (audio != null) audio.release();
            vsync.stop();
        }
    }

    private void loop() {
        long seen = 0, next = System.nanoTime();
        double acc = 0;
        int vsyncsSinceRun = 0;
        while (!quit) {
            Runnable j;
            while ((j = jobs.poll()) != null) j.run();
            if (paused) {
                synchronized (pauseLock) {
                    if (paused && jobs.isEmpty() && !quit) { try { pauseLock.wait(200); } catch (InterruptedException ignored) { } }
                }
                seen = vsync.count(); next = System.nanoTime(); acc = 0;
                continue;
            }
            double coreFps = Native.fps(); if (coreFps <= 0) coreFps = 60.0988;
            double hz = vsync.hz();
            int runs;
            double effFps;
            long v = vsync.waitAfter(seen, 50);
            if (v < 0) {                                    // no vsync ticks (window hidden): timer pacing
                next += (long) (1e9 / coreFps);
                long wait = next - System.nanoTime();
                if (wait > 0) { try { Thread.sleep(wait / 1000000, (int) (wait % 1000000)); } catch (InterruptedException ignored) { } }
                else if (wait < -100000000) next = System.nanoTime();
                runs = 1; effFps = coreFps;
            } else {
                long ticks = Math.min(v - seen, 4);
                seen = v;
                next = System.nanoTime();
                int m = (int) Math.round(hz / coreFps);
                if (m >= 1 && Math.abs(hz / m - coreFps) / coreFps < 0.02) {
                    vsyncsSinceRun += ticks;
                    runs = vsyncsSinceRun / m;
                    vsyncsSinceRun -= runs * m;
                    effFps = hz / m;
                } else {
                    acc += ticks * coreFps / hz;
                    runs = (int) acc; acc -= runs;
                    effFps = coreFps;
                }
                if (runs > 2) runs = 2;
            }
            if (runs == 0) continue;
            boolean ff = fast;
            if (ff) runs *= fastRuns;
            int pic = 0;
            boolean music = ff && ffMusic && audioOn && audio != null;
            Native.setMusicDivider(music ? fastRuns : 1);
            for (int i = 0; i < runs; i++) {
                int rr = Native.runFrame(keyBits | axisBits, px);
                if (rr != 0) pic = rr;
                frames++;
                int n = Native.audio(samples);
                if ((!ff || music) && audioOn && audio != null) audio.write(samples, n, coreFps / effFps);
                if (frames % 600 == 0) Native.saveFlush();   // the game's battery save, when it changed
            }
            if (frames - snapAt >= 8) { synchronized (ram) { Native.read(0, ram, ram.length); Native.readVideo(video); } snapAt = frames; }
            if (pic != 0) publish(pic >> 16, pic & 0xFFFF);
        }
    }

    private void publish(int w, int h) {
        Bitmap b = bufs[bufIdx];
        if (b == null || fw != w || fh != h) {
            fw = w; fh = h;
            for (int i = 0; i < 3; i++) bufs[i] = Bitmap.createBitmap(w, h, Bitmap.Config.RGB_565);
            b = bufs[bufIdx];
        }
        px.rewind();
        b.copyPixelsFromBuffer(px);
        synchronized (view.lock) { view.frame = b; }
        bufIdx = (bufIdx + 1) % 3;
        view.postInvalidateOnAnimation();
    }
}
