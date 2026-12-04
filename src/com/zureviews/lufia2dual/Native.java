package com.zureviews.lufia2dual;

import java.nio.ByteBuffer;

/** JNI entry points into libl2dual.so (the bsnes libretro core + glue in native/). After Jack's Native.java. */
public final class Native {
    static { System.loadLibrary("l2dual"); }
    private Native() {}
    public static native int init(String sysDir, String saveDir);
    public static native int load(String romPath);
    public static native void unload();
    public static native double fps();
    public static native double rate();
    /** Writes the cartridge save to disk if it changed. 1 written, 0 unchanged. */
    public static native int saveFlush();
    /** Runs one frame; returns (w << 16 | h) when a new picture was copied into dst. */
    public static native int runFrame(int pad, ByteBuffer dst);
    public static native int audio(short[] out);
    /** Copies work RAM (0 - 1FFFF) from off into out. */
    public static native void read(int off, byte[] out, int n);
    /** Video RAM (0 - FFFF) then the palette (10000 - 101FF) and screen settings (10200); out must hold 0x10210 bytes. */
    public static native void readVideo(byte[] out);
    public static native int stateSave(String path);
    public static native int stateLoad(String path);
    /** Cheat codes in use (space separated), "" for none. */
    public static native void setCheats(String codes);
    /** Slows the sound chip alone to 1/n, so music keeps its speed while n frames run for each one shown. */
    public static native void setMusicDivider(int n);
    /** One-shot write into work RAM (256 bytes at most). */
    public static native void write(int off, byte[] data);

    // ---- RetroAchievements (native/ra.c, rcheevos rc_client). Softcore only. ----
    public static native int raInit(String agent);
    public static native String raAgentClause();
    public static native void raLogin(String user, String passOrToken, boolean isToken);
    public static native void raLogout();
    public static native void raLoadGame(String romPath);
    public static native void raUnload();
    public static native void raReset();
    /** While blocked no frame is looked at, so nothing can unlock. */
    public static native void raBlock(boolean blocked);
    public static native void raResponse(int id, int status, byte[] body);
    public static native String raStatus();
    public static native String raToken();
    public static native String raPoll();
    public static native String raList();
    static volatile String agent = "Lufia2Dual";

    /** Called from native (any thread): does one rcheevos request on its own thread and hands the answer back. */
    static void httpRequest(final int id, final String url, final String post, final String contentType) {
        new Thread(new Runnable() { public void run() {
            int status = -2; byte[] body = new byte[0];   // -2: retryable client error
            java.net.HttpURLConnection c = null;
            try {
                c = (java.net.HttpURLConnection) new java.net.URL(url).openConnection();
                c.setConnectTimeout(15000); c.setReadTimeout(20000);
                c.setRequestProperty("User-Agent", agent);
                if (post != null) {
                    byte[] d = post.getBytes("UTF-8");
                    c.setRequestMethod("POST"); c.setDoOutput(true);
                    c.setRequestProperty("Content-Type", contentType);
                    c.setFixedLengthStreamingMode(d.length);
                    java.io.OutputStream o = c.getOutputStream(); o.write(d); o.close();
                }
                status = c.getResponseCode();
                java.io.InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
                if (in != null) {
                    java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream(); byte[] b = new byte[8192]; int n;
                    while ((n = in.read(b)) > 0) bo.write(b, 0, n);
                    in.close(); body = bo.toByteArray();
                }
            } catch (Throwable t) { status = -2; }
            finally { if (c != null) c.disconnect(); }
            try { raResponse(id, status, body); } catch (Throwable ignored) { }
        } }, "ra-http").start();
    }
}
