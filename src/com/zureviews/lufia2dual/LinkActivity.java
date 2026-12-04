package com.zureviews.lufia2dual;

import android.app.Activity;
import java.io.OutputStream;
import android.provider.MediaStore;
import android.os.Build;
import android.content.ContentValues;
import android.app.Presentation;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.database.Cursor;
import android.hardware.display.DisplayManager;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.view.Display;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.LinearLayout;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.RandomAccessFile;
import java.util.zip.CRC32;

/**
 * Lufia II Dual: a second-screen companion for Lufia II: Rise of the Sinistrals (USA). The game runs in this app's own bsnes core
 * on one screen and the companion page fills the other (a second display such as the AYN Thor's lower screen gets the page through
 * a Presentation; on one screen the two sit side by side or one above the other).
 *
 * Built on Super Mario Advance Dual and Link by Jack (github.com/Nihilspire/SMBA-Dual-Screen-Mods, GPL-2.0-or-later; credit:
 * "playtester"), by way of Sacred Stones DS. This app is GPL-3.0-or-later because bsnes is GPL-3.0. Nothing from the game ships:
 * the player picks their own ROM, and the page reads its tables at run time.
 */
public class LinkActivity extends Activity {
    static final int SLOTS = 8;
    static final String VERSION = "0.5";
    static final int PICK_ROM = 1;
    static final long ROM_CRC = 0x20F2AC29L;
    static final int ROM_SIZE = 0x280000;

    WebView web;
    volatile int ffSpeed = 4;
    volatile boolean ffMusic = true;
    GameView game;
    LinearLayout root;
    FrameLayout linkPane;
    Presentation presentation;
    DisplayManager displays;
    SharedPreferences prefs;
    volatile boolean labelButtons = true;   // true: pad A/B/X/Y are SNES A/B/X/Y (by label); false: by position
    File romFile;
    volatile int romState;                  // 0 none, 1 wrong file, 2 the right ROM
    volatile String romName = "";
    boolean ambient;
    int filter;
    /** The player has tapped CONTINUE (or START) on this launch; until then nothing runs. */
    volatile boolean go;
    volatile boolean menuOpen;              // the states screen is up: the game stays paused
    Emu emu;
    int keys;                               // buttons held (RETRO_DEVICE_ID_JOYPAD bits)
    final Handler ui = new Handler(Looper.getMainLooper());

    // RETRO_DEVICE_ID_JOYPAD_* bits
    static final int B = 1, Y = 1 << 1, SELECT = 1 << 2, START = 1 << 3, UP = 1 << 4, DOWN = 1 << 5, LEFT = 1 << 6, RIGHT = 1 << 7,
            A = 1 << 8, X = 1 << 9, L = 1 << 10, R = 1 << 11;

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        prefs = getSharedPreferences("lufia2dual", MODE_PRIVATE);
        labelButtons = prefs.getBoolean("labelButtons", true);
        filter = prefs.getInt("filter", 0);
        ambient = prefs.getBoolean("ambient", true);
        ffSpeed = prefs.getInt("ffSpeed", 4);
        ffMusic = prefs.getBoolean("ffMusic", true);
        romFile = new File(getFilesDir(), "rom.sfc");          // the battery save is saves/rom.srm
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        web = new WebView(this);
        web.setBackgroundColor(0xFF000000);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(true);
        s.setTextZoom(100);
        s.setSupportZoom(false);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setVerticalScrollBarEnabled(false);
        web.setHorizontalScrollBarEnabled(false);
        web.setWebViewClient(new WebViewClient());
        web.addJavascriptInterface(new Bridge(), "Native");

        root = new LinearLayout(this);
        root.setBackgroundColor(0xFF000000);
        linkPane = new FrameLayout(this);
        linkPane.addView(web, new FrameLayout.LayoutParams(-1, -1));
        game = new GameView(this); game.setFilter(filter); game.setAmbient(ambient);
        root.addView(game, new LinearLayout.LayoutParams(0, -1, 1));
        root.addView(linkPane, new LinearLayout.LayoutParams(0, -1, 1));
        setContentView(root);
        immersive();
        displays = (DisplayManager) getSystemService(Context.DISPLAY_SERVICE);
        displays.registerDisplayListener(new DisplayManager.DisplayListener() {
            public void onDisplayAdded(int id) { updatePresentation(); }
            public void onDisplayRemoved(int id) { updatePresentation(); }
            public void onDisplayChanged(int id) { arrange(); }
        }, ui);
        updatePresentation();
        arrange();
        new Thread(new Runnable() { public void run() {
            checkRom();
            raStart();
            ui.post(new Runnable() { public void run() { web.loadUrl("file:///android_asset/index.html"); startEmu(); } });
        } }, "rom").start();
    }

    void raPrompt() {
        final android.widget.EditText u = new android.widget.EditText(this), p = new android.widget.EditText(this);
        u.setHint("username"); u.setSingleLine(true); u.setText(prefs.getString("raUser", ""));
        u.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD | android.text.InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        p.setHint("password"); p.setSingleLine(true);
        p.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD);
        LinearLayout box = new LinearLayout(this); box.setOrientation(LinearLayout.VERTICAL);
        int pad = (int) (16 * getResources().getDisplayMetrics().density); box.setPadding(pad, pad / 2, pad, 0);
        box.addView(u, new LinearLayout.LayoutParams(-1, -2)); box.addView(p, new LinearLayout.LayoutParams(-1, -2));
        final android.app.AlertDialog d = new android.app.AlertDialog.Builder(this, android.R.style.Theme_DeviceDefault_Dialog_Alert)
            .setTitle("RetroAchievements").setView(box)
            .setPositiveButton("SIGN IN", new android.content.DialogInterface.OnClickListener() { public void onClick(android.content.DialogInterface di, int w) {
                String name = u.getText().toString().trim(), pw = p.getText().toString();
                if (name.isEmpty() || pw.isEmpty()) return;
                try { prefs.edit().putString("raUser", name).remove("raToken").apply(); Native.raLogin(name, pw, false); } catch (Throwable ignored) { }
            } })
            .setNegativeButton("CANCEL", null).create();
        d.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_VISIBLE | WindowManager.LayoutParams.SOFT_INPUT_ADJUST_PAN);
        d.setOnDismissListener(new android.content.DialogInterface.OnDismissListener() { public void onDismiss(android.content.DialogInterface di) { immersive(); } });
        d.show();
        final android.widget.EditText first = u.getText().length() > 0 ? p : u;
        first.requestFocus();
        first.postDelayed(new Runnable() { public void run() {
            android.view.inputmethod.InputMethodManager im = (android.view.inputmethod.InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
            if (im != null) im.showSoftInput(first, android.view.inputmethod.InputMethodManager.SHOW_FORCED);
        } }, 250);
    }

    /** RetroAchievements: create the client, then sign back in with the saved token (never the password). */
    void raStart() {
        try {
            Native.raInit(Native.agent);
            Native.agent = "Lufia2Dual/" + VERSION + " " + Native.raAgentClause();
            String u = prefs.getString("raUser", ""), t = prefs.getString("raToken", "");
            if (!u.isEmpty() && !t.isEmpty()) Native.raLogin(u, t, true);
        } catch (Throwable ignored) { }
    }

    @Override protected void onStart() { super.onStart(); startEmu(); unpause(); }
    @Override protected void onStop() {
        if (emu != null) { emu.setPaused(true); emu.flush(); }
        super.onStop();
    }
    /** Stops the emulator thread and waits for it to let go of the core (a new one can't load until it has). */
    void stopEmu() {
        Emu e = emu; emu = null;
        if (e == null) return;
        e.quit();
        try { e.join(2000); } catch (InterruptedException x) { }
    }
    @Override protected void onDestroy() {
        stopEmu();
        if (presentation != null) { try { presentation.dismiss(); } catch (Exception e) { } }
        super.onDestroy();
    }
    @Override public void onConfigurationChanged(Configuration c) { super.onConfigurationChanged(c); arrange(); }
    @Override public void onWindowFocusChanged(boolean f) { super.onWindowFocusChanged(f); if (f) immersive(); }
    @Override public void onBackPressed() { moveTaskToBack(true); }

    void immersive() { immersive(getWindow().getDecorView()); }
    static void immersive(View v) {
        v.setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE
            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
            | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY);
    }
    void js(final String code) { ui.post(new Runnable() { public void run() { web.evaluateJavascript(code, null); } }); }

    // ------------------------------------------------------------------ screens
    /** One display: the game and the page side by side (wide window) or one above the other. A second display: the game fills this one. */
    void arrange() {
        boolean wide = root.getWidth() > 0 ? root.getWidth() >= root.getHeight()
            : getResources().getConfiguration().orientation == Configuration.ORIENTATION_LANDSCAPE;
        root.setOrientation(wide ? LinearLayout.HORIZONTAL : LinearLayout.VERTICAL);
        boolean own = presentation != null;
        linkPane.setVisibility(own ? View.GONE : View.VISIBLE);
        LinearLayout.LayoutParams gp = (LinearLayout.LayoutParams) game.getLayoutParams(), lp = (LinearLayout.LayoutParams) linkPane.getLayoutParams();
        gp.width = wide ? 0 : -1; gp.height = wide ? -1 : 0; gp.weight = own ? 1 : (wide ? 3 : 1);
        lp.width = wide ? 0 : -1; lp.height = wide ? -1 : 0; lp.weight = wide ? 2 : 1;
        game.setLayoutParams(gp); linkPane.setLayoutParams(lp);
    }

    void updatePresentation() {
        Display target = null;
        Display mine = getWindowManager().getDefaultDisplay();
        for (Display d : displays.getDisplays(DisplayManager.DISPLAY_CATEGORY_PRESENTATION))
            if (d.getDisplayId() != mine.getDisplayId()) { target = d; break; }
        if (presentation != null && (target == null || presentation.getDisplay().getDisplayId() != target.getDisplayId())) {
            ((ViewGroup) web.getParent()).removeView(web);
            presentation.dismiss();
            presentation = null;
            linkPane.addView(web, new FrameLayout.LayoutParams(-1, -1));
        }
        if (target != null && presentation == null) {
            try {
                presentation = new LinkPresentation(this, target);
                // The page's window can be touched but never takes input focus, so tapping it doesn't pull the controller
                // away from the game (Android moves focus to the last touched display otherwise).
                presentation.getWindow().addFlags(WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                ((ViewGroup) web.getParent()).removeView(web);
                FrameLayout box = new FrameLayout(presentation.getContext());
                box.setBackgroundColor(0xFF000000);
                box.addView(web, new FrameLayout.LayoutParams(-1, -1));
                presentation.setContentView(box);
                presentation.show();
                immersive(presentation.getWindow().getDecorView());
            } catch (Exception e) {
                presentation = null;
                if (web.getParent() == null) linkPane.addView(web, new FrameLayout.LayoutParams(-1, -1));
            }
        }
        arrange();
    }

    /** The page's window hands any key or stick input it receives straight back to the game. */
    final class LinkPresentation extends Presentation {
        LinkPresentation(Context c, Display d) { super(c, d); }
        @Override public boolean dispatchKeyEvent(KeyEvent e) { return LinkActivity.this.dispatchKeyEvent(e); }
        @Override public boolean dispatchGenericMotionEvent(MotionEvent e) {
            return (e.getSource() & InputDevice.SOURCE_JOYSTICK) == InputDevice.SOURCE_JOYSTICK
                    ? LinkActivity.this.dispatchGenericMotionEvent(e) : super.dispatchGenericMotionEvent(e);
        }
    }

    // ------------------------------------------------------------------ the emulator
    void startEmu() {
        if (!go || emu != null || romState != 2) return;
        File saves = new File(getFilesDir(), "saves"), states = new File(getFilesDir(), "states");
        saves.mkdirs(); states.mkdirs();
        emu = new Emu(game, new Emu.Host() { public void osd(String s) { game.showOsd(s); } },
            romFile.getAbsolutePath(), getFilesDir().getAbsolutePath(), saves.getAbsolutePath(), states.getAbsolutePath());
        emu.cheats = prefs.getString("cheats", "");
        emu.ffMusic = ffMusic;
        emu.fastRuns = ffSpeed;
        emu.start();
        unpause();
    }
    void unpause() { Emu e = emu; if (e != null && !menuOpen) e.setPaused(false); }
    File stateFile(int slot) { return new File(new File(getFilesDir(), "states"), "slot" + slot + ".state"); }
    /** CONTINUE on the start screen, or START / A on the controller. */
    void begin() {
        if (go) return;
        go = true;
        startEmu();
        unpause();
    }

    // ------------------------------------------------------------------ input
    @Override public boolean dispatchKeyEvent(KeyEvent e) {
        int code = e.getKeyCode();
        if (code == KeyEvent.KEYCODE_VOLUME_UP || code == KeyEvent.KEYCODE_VOLUME_DOWN || code == KeyEvent.KEYCODE_VOLUME_MUTE
            || code == KeyEvent.KEYCODE_BACK) return super.dispatchKeyEvent(e);
        boolean down = e.getAction() == KeyEvent.ACTION_DOWN, first = e.getRepeatCount() == 0;
        if (!go) {                                         // the start screen: START or A continues
            if (down && first && romState == 2 && (code == KeyEvent.KEYCODE_BUTTON_START || code == KeyEvent.KEYCODE_BUTTON_A
                || code == KeyEvent.KEYCODE_ENTER)) begin();
            return true;
        }
        int bit = 0;
        boolean lab = labelButtons;                        // by position: Android's A is the lower face button, the SNES's B
        switch (code) {
            case KeyEvent.KEYCODE_BUTTON_A: bit = lab ? A : B; break;
            case KeyEvent.KEYCODE_BUTTON_B: bit = lab ? B : A; break;
            case KeyEvent.KEYCODE_BUTTON_X: bit = lab ? X : Y; break;
            case KeyEvent.KEYCODE_BUTTON_Y: bit = lab ? Y : X; break;
            case KeyEvent.KEYCODE_DPAD_UP: bit = UP; break;
            case KeyEvent.KEYCODE_DPAD_DOWN: bit = DOWN; break;
            case KeyEvent.KEYCODE_DPAD_LEFT: bit = LEFT; break;
            case KeyEvent.KEYCODE_DPAD_RIGHT: bit = RIGHT; break;
            case KeyEvent.KEYCODE_BUTTON_L1: bit = L; break;
            case KeyEvent.KEYCODE_BUTTON_R1: bit = R; break;
            case KeyEvent.KEYCODE_BUTTON_SELECT: case KeyEvent.KEYCODE_SHIFT_RIGHT: bit = SELECT; break;
            case KeyEvent.KEYCODE_BUTTON_START: case KeyEvent.KEYCODE_ENTER: bit = START; break;
            case KeyEvent.KEYCODE_BUTTON_THUMBL: case KeyEvent.KEYCODE_TAB: if (down && first) toggleFast(); return true;
            default: return super.dispatchKeyEvent(e);
        }
        if (down) keys |= bit; else keys &= ~bit;
        if (emu != null) emu.keyBits = keys;
        return true;
    }

    @Override public boolean dispatchGenericMotionEvent(MotionEvent e) {
        if ((e.getSource() & InputDevice.SOURCE_JOYSTICK) != InputDevice.SOURCE_JOYSTICK || e.getAction() != MotionEvent.ACTION_MOVE)
            return super.dispatchGenericMotionEvent(e);
        float x = e.getAxisValue(MotionEvent.AXIS_HAT_X), y = e.getAxisValue(MotionEvent.AXIS_HAT_Y);
        float sx = e.getAxisValue(MotionEvent.AXIS_X), sy = e.getAxisValue(MotionEvent.AXIS_Y);
        if (Math.abs(sx) > Math.abs(x)) x = sx;
        if (Math.abs(sy) > Math.abs(y)) y = sy;
        int b = 0;
        if (x < -0.5f) b |= LEFT; else if (x > 0.5f) b |= RIGHT;
        if (y < -0.5f) b |= UP; else if (y > 0.5f) b |= DOWN;
        if (emu != null) emu.axisBits = b;
        return true;
    }

    /** Fast-forward, from the page's button or L3: several frames per refresh; the music keeps its speed, or is muted (a setting). */
    boolean toggleFast() {
        if (emu == null) return false;
        emu.fastRuns = ffSpeed;
        emu.fast = !emu.fast;
        game.showOsd(emu.fast ? "FAST FORWARD" : "NORMAL SPEED");
        return emu.fast;
    }

    // ------------------------------------------------------------------ the player's ROM
    void checkRom() {
        try {
            if (!romFile.exists()) { romState = 0; return; }
            CRC32 c = new CRC32(); byte[] buf = new byte[1 << 16]; int r;
            InputStream in = new java.io.FileInputStream(romFile);
            while ((r = in.read(buf)) > 0) c.update(buf, 0, r);
            in.close();
            romState = c.getValue() == ROM_CRC ? 2 : 1;
            romName = prefs.getString("romName", "");
        } catch (Exception e) { romState = 0; }
    }
    void pickRom() {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        i.addCategory(Intent.CATEGORY_OPENABLE);
        i.setType("*/*");
        try { startActivityForResult(i, PICK_ROM); } catch (Exception e) { }
    }
    @Override protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req != PICK_ROM || res != RESULT_OK || data == null || data.getData() == null) return;
        final Uri uri = data.getData();
        new Thread(new Runnable() { public void run() {
            String name = "rom";
            Cursor c = null;
            try {
                c = getContentResolver().query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null);
                if (c != null && c.moveToFirst() && c.getString(0) != null) name = c.getString(0);
            } catch (Exception e) { } finally { if (c != null) c.close(); }
            try {
                InputStream in = getContentResolver().openInputStream(uri);
                ByteArrayOutputStream all = new ByteArrayOutputStream();
                byte[] buf = new byte[1 << 16]; int r;
                while ((r = in.read(buf)) > 0 && all.size() <= (8 << 20)) all.write(buf, 0, r);
                in.close();
                byte[] d = all.toByteArray();
                int skip = d.length == ROM_SIZE + 512 ? 512 : 0;          // a copier header is dropped
                CRC32 crc = new CRC32(); crc.update(d, skip, d.length - skip);
                if (d.length - skip == ROM_SIZE && crc.getValue() == ROM_CRC) {   // only keep the right game
                    stopEmu();
                    File tmp = new File(getFilesDir(), "rom.tmp");
                    FileOutputStream out = new FileOutputStream(tmp); out.write(d, skip, ROM_SIZE); out.close();
                    tmp.renameTo(romFile);
                    prefs.edit().putString("romName", name).apply();
                    romName = name; romState = 2; go = true;                    // just chosen: no second tap
                } else if (romState != 2) romState = 1;                         // a good ROM already kept stays
            } catch (Exception e) { if (romState != 2) romState = 1; }
            ui.post(new Runnable() { public void run() { startEmu(); unpause(); } });
            js("window.onRom&&onRom()");
        } }, "rom-pick").start();
    }

    String problem() {
        if (romState == 0) return "norom";
        if (romState == 1) return "badrom";
        if (!go) return "start";
        Emu e = emu;
        if (e != null && !e.error.isEmpty()) return "error";
        return e != null && e.started ? "" : "loading";
    }

    /** window.Native for the page. */
    final class Bridge {
        @JavascriptInterface public String version() { return VERSION; }
        @JavascriptInterface public String problem() { return LinkActivity.this.problem(); }
        @JavascriptInterface public void begin() { ui.post(new Runnable() { public void run() { LinkActivity.this.begin(); } }); }
        @JavascriptInterface public String romName() { return romName; }
        @JavascriptInterface public void pickRom() { ui.post(new Runnable() { public void run() { LinkActivity.this.pickRom(); } }); }
        /** "5a4:4,5ac:1" (hex work-RAM offset, decimal length) -> hex of those bytes, "" until the game is running. */
        @JavascriptInterface public String mem(String spec) {
            Emu e = emu;
            if (e == null || !e.started) return "";
            StringBuilder o = new StringBuilder();
            try {
                synchronized (e.ram) {
                    for (String part : spec.split(",")) {
                        int colon = part.indexOf(':');
                        int off = Integer.parseInt(colon < 0 ? part : part.substring(0, colon), 16);
                        int n = colon < 0 ? 1 : Integer.parseInt(part.substring(colon + 1));
                        for (int i = 0; i < n && off + i >= 0 && off + i < e.ram.length && o.length() < 0x40000; i++) {
                            int v = e.ram[off + i] & 255;
                            o.append(Character.forDigit(v >> 4, 16)).append(Character.forDigit(v & 15, 16));
                        }
                    }
                }
            } catch (NumberFormatException x) { return ""; }
            return o.toString();
        }
        /** Hex of video RAM (0 - FFFF) and palette (10000 - 101FF) from the same moment as mem(). */
        @JavascriptInterface public String video(int off, int len) {
            Emu e = emu;
            if (e == null || !e.started || off < 0 || len <= 0 || off + len > e.video.length) return "";
            char[] o = new char[len * 2];
            synchronized (e.ram) {
                for (int i = 0; i < len; i++) { int v = e.video[off + i] & 255; o[2 * i] = Character.forDigit(v >> 4, 16); o[2 * i + 1] = Character.forDigit(v & 15, 16); }
            }
            return new String(o);
        }
        @JavascriptInterface public String rom(int off, int len) {
            if (romState != 2 || off < 0 || len <= 0 || len > 0x40000) return "";
            try {
                RandomAccessFile f = new RandomAccessFile(romFile, "r");
                try {
                    if (off >= f.length()) return "";
                    byte[] b = new byte[(int) Math.min(len, f.length() - off)];
                    f.seek(off); f.readFully(b);
                    return Base64.encodeToString(b, Base64.NO_WRAP);
                } finally { f.close(); }
            } catch (Exception e) { return ""; }
        }
        /** Saves all of work RAM to a file the player can pull off the device (for working out more addresses). */
        /** Writes work RAM, video RAM, palette and screen settings to one file, in Downloads where the system allows it
         *  without any permission (Android 10+). Returns a description of where it went, "" on failure. */
        @JavascriptInterface public String dumpRam() {
            Emu e = emu;
            if (e == null || !e.started) return "";
            byte[] ram, video;
            synchronized (e.ram) { ram = e.ram.clone(); video = e.video.clone(); }
            String name = "lufia2-dump-" + System.currentTimeMillis() + ".bin";
            try {
                if (Build.VERSION.SDK_INT >= 29) {
                    ContentValues v = new ContentValues();
                    v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
                    v.put(MediaStore.MediaColumns.MIME_TYPE, "application/octet-stream");
                    Uri u = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                    OutputStream out = getContentResolver().openOutputStream(u);
                    out.write(ram); out.write(video); out.close();
                    return "Downloads/" + name;
                }
                File f = new File(getExternalFilesDir(null), name);
                FileOutputStream out = new FileOutputStream(f);
                out.write(ram); out.write(video); out.close();
                return f.getAbsolutePath();
            } catch (Exception x) { return ""; }
        }
        // ---- RetroAchievements ----
        @JavascriptInterface public String raStatus() {
            try {
                String st = Native.raStatus();
                if (st.contains("\"login\":2")) {      // signed in: keep the token for next launch
                    String t = Native.raToken();
                    if (!t.isEmpty() && !t.equals(prefs.getString("raToken", ""))) prefs.edit().putString("raToken", t).apply();
                }
                return st;
            } catch (Throwable t) { return "{\"login\":0,\"lerr\":\"RA unavailable\",\"game\":0}"; }
        }
        @JavascriptInterface public void raLogin(String user, String pass) {
            try { user = user.trim(); prefs.edit().putString("raUser", user).remove("raToken").apply(); Native.raLogin(user, pass, false); } catch (Throwable ignored) { }
        }
        @JavascriptInterface public void raLogout() {
            try { Native.raLogout(); } catch (Throwable ignored) { }
            prefs.edit().remove("raToken").remove("raUser").apply();
        }
        /** The sign-in form is a real Android dialog: the page's own text fields never raised the keyboard on the handheld. */
        @JavascriptInterface public void raPrompt() { ui.post(new Runnable() { public void run() { LinkActivity.this.raPrompt(); } }); }
        @JavascriptInterface public String raUser() { return prefs.getString("raUser", ""); }
        @JavascriptInterface public String raList() { try { return Native.raList(); } catch (Throwable t) { return "[]"; } }
        @JavascriptInterface public String raPoll() { try { return Native.raPoll(); } catch (Throwable t) { return ""; } }
        /** The cheat codes switched on, space separated. */
        @JavascriptInterface public String cheats() { return prefs.getString("cheats", ""); }
        @JavascriptInterface public void setCheats(String codes) {
            if (codes == null || codes.length() > 4000 || !codes.matches("[0-9A-Fa-f +\\-]*")) return;
            prefs.edit().putString("cheats", codes).apply();
            Emu e = emu;
            if (e != null) e.setCheats(codes);
        }
        /** Opens/closes the states screen; the game is paused while it is open and held keys are released. */
        @JavascriptInterface public void stateMenu(final boolean open) {
            ui.post(new Runnable() { public void run() {
                menuOpen = open; Emu e = emu;
                if (open) { keys = 0; if (e != null) { e.keyBits = 0; e.setPaused(true); } } else unpause();
            } });
        }
        /** Modified time (ms) of each state slot, 0 for an empty one: "t1,t2,t3". */
        @JavascriptInterface public String slots() {
            StringBuilder b = new StringBuilder();
            for (int i = 1; i <= SLOTS; i++) { File f = stateFile(i); b.append(i > 1 ? "," : "").append(f.isFile() && f.length() > 0 ? f.lastModified() : 0); }
            return b.toString();
        }
        @JavascriptInterface public void saveSlot(int n) { Emu e = emu; if (e != null && n >= 1 && n <= SLOTS) e.saveState(n); }
        @JavascriptInterface public void loadSlot(int n) { Emu e = emu; if (e != null && n >= 1 && n <= SLOTS && stateFile(n).isFile()) e.loadState(n); }
        @JavascriptInterface public boolean ambient() { return ambient; }
        @JavascriptInterface public void setAmbient(final boolean v) { ambient = v; prefs.edit().putBoolean("ambient", v).apply(); ui.post(new Runnable() { public void run() { game.setAmbient(v); } }); }
        @JavascriptInterface public int filter() { return filter; }
        @JavascriptInterface public void setFilter(final int v) { filter = v; prefs.edit().putInt("filter", v).apply(); ui.post(new Runnable() { public void run() { game.setFilter(v); } }); }
        @JavascriptInterface public boolean labelButtons() { return labelButtons; }
        @JavascriptInterface public void setLabelButtons(boolean v) { labelButtons = v; prefs.edit().putBoolean("labelButtons", v).apply(); }
        @JavascriptInterface public String diag() {
            Emu e = emu;
            return "built-in bsnes" + (e == null ? ", not started" : ", frames " + e.frames) + (e != null && !e.error.isEmpty() ? " | " + e.error : "");
        }
        @JavascriptInterface public int ffSpeed() { return ffSpeed; }
        @JavascriptInterface public void setFfSpeed(int v) {
            ffSpeed = Math.max(2, Math.min(8, v)); prefs.edit().putInt("ffSpeed", ffSpeed).apply();
            Emu e = emu; if (e != null) e.fastRuns = ffSpeed;
        }
        @JavascriptInterface public boolean ffMusic() { return ffMusic; }
        @JavascriptInterface public void setFfMusic(boolean v) {
            ffMusic = v; prefs.edit().putBoolean("ffMusic", v).apply();
            Emu e = emu; if (e != null) e.ffMusic = v;
        }
        /** The picture saved with a state slot, as base64 PNG; "" if there is none. */
        @JavascriptInterface public String slotImage(int n) {
            if (n < 1 || n > SLOTS) return "";
            File f = new File(new File(getFilesDir(), "states"), "slot" + n + ".png");
            if (!f.isFile() || f.length() > (1 << 20)) return "";
            try {
                RandomAccessFile in = new RandomAccessFile(f, "r");
                try { byte[] b = new byte[(int) in.length()]; in.readFully(b); return Base64.encodeToString(b, Base64.NO_WRAP); }
                finally { in.close(); }
            } catch (Exception e) { return ""; }
        }
        /** "bad:hex;1f4:hex": one-shot writes into work RAM (hex offset : hex bytes). False if nothing was written. */
        @JavascriptInterface public boolean poke(String spec) {
            Emu e = emu;
            if (e == null || !e.started || spec == null || spec.length() > 8000 || !spec.matches("[0-9a-f:;]+")) return false;
            String[] parts = spec.split(";");
            int[] offs = new int[parts.length];
            byte[][] data = new byte[parts.length][];
            try {
                for (int i = 0; i < parts.length; i++) {
                    String[] kv = parts[i].split(":");
                    if (kv.length != 2 || (kv[1].length() & 1) != 0) return false;
                    offs[i] = Integer.parseInt(kv[0], 16);
                    int len = kv[1].length() / 2;
                    if (len < 1 || len > 256 || offs[i] < 0 || offs[i] + len > e.ram.length) return false;
                    data[i] = new byte[len];
                    for (int k = 0; k < len; k++) data[i][k] = (byte) Integer.parseInt(kv[1].substring(2 * k, 2 * k + 2), 16);
                }
            } catch (NumberFormatException x) { return false; }
            e.poke(offs, data);
            return true;
        }
        /** True once a cheat has been used since the game was started (achievements are off until then). */
        @JavascriptInterface public boolean cheated() { Emu e = emu; return e != null && e.cheated; }
        @JavascriptInterface public boolean toggleFastForward() { return LinkActivity.this.toggleFast(); }
        @JavascriptInterface public boolean fastForward() { Emu e = emu; return e != null && e.fast; }
    }
}
