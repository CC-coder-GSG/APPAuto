package com.omniqa.learning;

import android.animation.ValueAnimator;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Shader;
import android.os.Build;
import android.os.SystemClock;
import android.view.View;

/** 封面和设置页的背景：层层起伏的纸山与落日，与登录页的画面（topic-art.js 的 paper）是同一构图。 */
final class PaperView extends View {
    private static final int LAYERS = 7;
    private static final int HIGH = 0xFFF28533, LOW = 0xFF42120F;
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path path = new Path();
    private final Shader[] shades = new Shader[LAYERS];
    private Shader sky, dim;
    private final boolean moving = Build.VERSION.SDK_INT < Build.VERSION_CODES.O || ValueAnimator.areAnimatorsEnabled();

    PaperView(Context context) { super(context); }

    @Override
    protected void onSizeChanged(int w, int h, int ow, int oh) {
        if (w == 0) return;
        sky = new LinearGradient(0, 0, w * 0.3f, w * 0.6f, 0xFFD98440, 0xFFFCA64B, Shader.TileMode.CLAMP);
        dim = new LinearGradient(0, 0, 0, h, 0x1A320C04, 0x8C320C04, Shader.TileMode.CLAMP);
        for (int i = 0; i < LAYERS; i++) {
            int c = mix(HIGH, LOW, (float) Math.pow(i / (LAYERS - 1f), 0.8));
            float y = w * (0.30f + 0.135f * i);
            shades[i] = new LinearGradient(0, y - w * 0.08f, 0, y + w * 0.24f, mix(c, Color.WHITE, 0.07f), mix(c, Color.BLACK, 0.16f), Shader.TileMode.CLAMP);
        }
    }

    private static int mix(int a, int b, float k) {
        return Color.rgb(Math.round(Color.red(a) + (Color.red(b) - Color.red(a)) * k), Math.round(Color.green(a) + (Color.green(b) - Color.green(a)) * k), Math.round(Color.blue(a) + (Color.blue(b) - Color.blue(a)) * k));
    }

    @Override
    protected void onDraw(Canvas canvas) {
        int w = getWidth(), h = getHeight();
        if (sky == null) return;
        float t = moving ? 28 + SystemClock.uptimeMillis() % 3_600_000 / 1000f : 28, density = getResources().getDisplayMetrics().density;
        paint.clearShadowLayer();
        paint.setShader(sky);
        canvas.drawRect(0, 0, w, h, paint);
        paint.setShader(null);
        paint.setColor(0xFFFDE9B0);
        canvas.drawCircle(w * 0.70f, w * (0.30f + 0.012f * (float) Math.sin(t * 0.5)), w * 0.17f, paint);
        for (int i = 0; i < LAYERS; i++) {
            path.rewind();
            path.moveTo(-20, h + 60);
            for (int s = -1; s <= 41; s++) {
                float x = s / 40f;
                float y = 0.30f + 0.135f * i + 0.060f * (float) Math.sin(x * (3.1 + 0.5 * i) + t * (0.22 + 0.03 * i) + i * 1.9) + 0.026f * (float) Math.sin(x * 8.3 - t * 0.31 + i * 2.7);
                path.lineTo(x * w, y * w);
            }
            path.lineTo(w + 20, h + 60);
            path.close();
            paint.setShader(shades[i]);
            paint.setShadowLayer(12 * density, 0, -4 * density, 0x66200804);
            canvas.drawPath(path, paint);
        }
        paint.clearShadowLayer();
        paint.setShader(dim);
        canvas.drawRect(0, 0, w, h, paint);
        if (moving && isShown()) postInvalidateDelayed(33);
    }
}
