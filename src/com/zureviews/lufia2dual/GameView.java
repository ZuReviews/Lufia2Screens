package com.zureviews.lufia2dual;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Rect;
import android.graphics.RectF;
import android.view.View;

/** Draws the SNES picture at the biggest 4:3 size that fits (black around it), plus a short on-screen message. */
final class GameView extends View {
    final Object lock = new Object();
    Bitmap frame;                       // written by the emulation thread under lock
    volatile String osd = "";
    volatile long osdUntil;
    private final Paint pix = new Paint(), txt = new Paint(), box = new Paint();
    private final Rect src = new Rect();
    private final RectF dst = new RectF();
    private volatile boolean amb;           // blurred copy of the picture behind it, filling the side bars
    private Bitmap b1, b2, b3; private Canvas k1, k2, k3;
    private final Paint ambP = new Paint(Paint.FILTER_BITMAP_FLAG), dimP = new Paint();
    private final Rect sr = new Rect(), dr = new Rect();
    private final RectF ambR = new RectF();
    void setAmbient(boolean on) { amb = on; postInvalidate(); }
    private void drawAmbient(Canvas c, Bitmap f, float W, float H) {
        if (b1 == null) {
            b1 = Bitmap.createBitmap(120, 80, Bitmap.Config.ARGB_8888); b2 = Bitmap.createBitmap(60, 40, Bitmap.Config.ARGB_8888); b3 = Bitmap.createBitmap(30, 20, Bitmap.Config.ARGB_8888);
            k1 = new Canvas(b1); k2 = new Canvas(b2); k3 = new Canvas(b3); dimP.setColor(0x99000000);
        }
        sr.set(0, 0, f.getWidth(), f.getHeight());                       // halve three times: each step is a box average, so this is a real blur
        dr.set(0, 0, 120, 80); k1.drawBitmap(f, sr, dr, ambP);
        sr.set(0, 0, 120, 80); dr.set(0, 0, 60, 40); k2.drawBitmap(b1, sr, dr, ambP);
        sr.set(0, 0, 60, 40); dr.set(0, 0, 30, 20); k3.drawBitmap(b2, sr, dr, ambP);
        float s = Math.max(W / 30f, H / 20f), w = 30 * s, h = 20 * s;     // cover the whole view, cropping what doesn't fit
        RectF d = ambR; d.set((W - w) / 2, (H - h) / 2, (W + w) / 2, (H + h) / 2);
        sr.set(0, 0, 30, 20); c.drawBitmap(b3, sr, d, ambP);
        c.drawRect(0, 0, W, H, dimP);
    }
    private volatile int filter;          // 0 off, 1 LCD3x grid, 2 LCD grid v2 (grid + RGB sub-pixels), 3 CRT (scanlines + vignette)
    private Bitmap mask; private int mw, mh, mcols, mrows, mmode;
    private final Paint gridP = new Paint(), maskP = new Paint(), mulP = new Paint();
    { mulP.setXfermode(new android.graphics.PorterDuffXfermode(android.graphics.PorterDuff.Mode.MULTIPLY)); }

    void setFilter(int m) { filter = m; postInvalidate(); }

    /** The filter's mask, drawn once per size into a bitmap that is laid over each frame (mode 1 blends dark lines, modes 2-3 multiply). */
    private void ensureMask(int w, int h, int cols, int rows, int mode) {
        if (mask != null && mw == w && mh == h && mcols == cols && mrows == rows && mmode == mode) return;
        if (mask != null) mask.recycle();
        mask = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888); mw = w; mh = h; mcols = cols; mrows = rows; mmode = mode;
        Canvas mc = new Canvas(mask);
        float sx = w / (float) cols, sy = h / (float) rows, th = Math.max(1f, Math.min(sx, sy) / 3f);
        if (mode == 1) {
            gridP.setColor(Color.argb(105, 0, 0, 0)); gridP.setStrokeWidth(th); gridP.setAntiAlias(true);
            for (int i = 1; i < cols; i++) mc.drawLine(i * sx, 0, i * sx, h, gridP);
            for (int j = 1; j < rows; j++) mc.drawLine(0, j * sy, w, j * sy, gridP);
        } else if (mode == 2) {
            mc.drawColor(Color.WHITE);
            gridP.setAntiAlias(true); gridP.setStyle(Paint.Style.FILL);
            for (int i = 0; i < cols; i++) {                                  // each pixel's three sub-pixel columns, lit one colour each
                float x0 = i * sx, t = sx / 3f;
                gridP.setColor(Color.rgb(255, 175, 175)); mc.drawRect(x0, 0, x0 + t, h, gridP);
                gridP.setColor(Color.rgb(175, 255, 175)); mc.drawRect(x0 + t, 0, x0 + 2 * t, h, gridP);
                gridP.setColor(Color.rgb(175, 175, 255)); mc.drawRect(x0 + 2 * t, 0, x0 + sx, h, gridP);
            }
            gridP.setColor(Color.rgb(120, 120, 120)); gridP.setStrokeWidth(th); gridP.setStyle(Paint.Style.STROKE);
            for (int i = 1; i < cols; i++) mc.drawLine(i * sx, 0, i * sx, h, gridP);
            for (int j = 1; j < rows; j++) mc.drawLine(0, j * sy, w, j * sy, gridP);
        } else {
            mc.drawColor(Color.WHITE);
            gridP.setStyle(Paint.Style.FILL); gridP.setAntiAlias(false);
            for (int j = 0; j < rows; j++) {                                  // a scanline per source row: bright in the middle, dark between rows
                float y0 = j * sy;
                gridP.setShader(new android.graphics.LinearGradient(0, y0, 0, y0 + sy, new int[] { Color.rgb(120, 120, 120), Color.WHITE, Color.WHITE, Color.rgb(120, 120, 120) }, new float[] { 0f, .35f, .65f, 1f }, android.graphics.Shader.TileMode.CLAMP));
                mc.drawRect(0, y0, w, y0 + sy + 1, gridP);
            }
            gridP.setShader(null);
            Paint v = new Paint(); v.setShader(new android.graphics.RadialGradient(w / 2f, h / 2f, (float) Math.hypot(w, h) / 2f, new int[] { Color.WHITE, Color.WHITE, Color.rgb(165, 165, 165) }, new float[] { 0f, .55f, 1f }, android.graphics.Shader.TileMode.CLAMP));
            mc.drawRect(0, 0, w, h, v);
        }
    }

    GameView(Context c) {
        super(c);
        pix.setFilterBitmap(false);
        pix.setDither(false);
        txt.setColor(0xFFE6B84A); txt.setAntiAlias(true); txt.setTextAlign(Paint.Align.CENTER); txt.setFakeBoldText(true);
        box.setColor(0xC0000000);
        setBackgroundColor(0xFF000000);
    }

    void showOsd(String s) { osd = s; osdUntil = System.currentTimeMillis() + 1500; postInvalidate(); }

    @Override protected void onDraw(Canvas c) {
        c.drawColor(0xFF000000);
        Bitmap f;
        synchronized (lock) {
            f = frame;
            if (f == null) return;
            float W = getWidth(), H = getHeight();
            float gh = Math.min(H, W * 3f / 4f), gw = gh * 4f / 3f;
            dst.set(Math.round((W - gw) / 2), Math.round((H - gh) / 2), Math.round((W + gw) / 2), Math.round((H + gh) / 2));
            src.set(0, 0, f.getWidth(), f.getHeight());
            if (amb && (W - gw > 2 || H - gh > 2)) drawAmbient(c, f, W, H);
            c.drawBitmap(f, src, dst, pix);
            int fm = filter;
            if (fm > 0 && f.getWidth() <= 256 && dst.width() >= f.getWidth() * 2) {
                ensureMask(Math.round(dst.width()), Math.round(dst.height()), f.getWidth(), f.getHeight(), fm);
                c.drawBitmap(mask, dst.left, dst.top, fm == 1 ? maskP : mulP);
            }
        }
        if (System.currentTimeMillis() < osdUntil) {
            float sz = Math.max(18, getHeight() / 22f);
            txt.setTextSize(sz);
            String t = osd;
            float w = txt.measureText(t) + sz, x = getWidth() / 2f, y = dst.top + sz * 1.6f;
            c.drawRect(x - w / 2, y - sz * 1.2f, x + w / 2, y + sz * 0.4f, box);
            c.drawText(t, x, y, txt);
            postInvalidateDelayed(100);
        }
    }
}
