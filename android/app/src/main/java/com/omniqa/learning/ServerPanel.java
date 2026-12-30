package com.omniqa.learning;

import android.annotation.SuppressLint;
import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.Handler;
import android.os.Looper;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.util.function.Consumer;

/** 服务器设置与连接失败页，外观与登录页一致。先测试能连上再保存，连不上时在原处说明原因。 */
@SuppressLint("ViewConstructor")
final class ServerPanel extends FrameLayout {
    private static final int SOFT = 0xE0FFFFFF;
    private static final int GLASS = 0x57280C06;
    private final LinearLayout form;
    private final EditText input;
    private final TextView error;
    private final TextView connect;
    private final Runnable onClose;
    private final Consumer<String> onSave;
    private final FrameLayout back;
    private boolean busy;

    /** 打开 App 等待页面时显示的封面，与系统启动画面和登录页连成一体。 */
    static View cover(Context context) {
        FrameLayout f = new FrameLayout(context);
        f.addView(new PaperView(context), MainActivity.fill());
        ImageView mark = new ImageView(context);
        mark.setImageResource(R.drawable.ic_mark);
        int size = (int) (200 * context.getResources().getDisplayMetrics().density);
        f.addView(mark, new FrameLayout.LayoutParams(size, size, Gravity.CENTER));
        f.setClickable(true);
        return f;
    }

    ServerPanel(Context context, String current, String problem, Runnable onClose, Consumer<String> onSave) {
        super(context);
        this.onClose = onClose;
        this.onSave = onSave;
        setClickable(true); // 不让点击落到下面的页面
        addView(new PaperView(context), MainActivity.fill());

        ScrollView scroll = new ScrollView(context);
        scroll.setFillViewport(true);
        scroll.setVerticalScrollBarEnabled(false);
        scroll.setClipToPadding(false);
        form = new LinearLayout(context);
        form.setOrientation(LinearLayout.VERTICAL);
        form.setGravity(Gravity.CENTER_VERTICAL);
        scroll.addView(form, new ScrollView.LayoutParams(-1, -2));
        FrameLayout.LayoutParams at = new FrameLayout.LayoutParams(-1, -1, Gravity.CENTER_HORIZONTAL);
        addView(scroll, at);

        ImageView mark = new ImageView(context);
        mark.setImageResource(R.drawable.ic_mark);
        mark.setScaleType(ImageView.ScaleType.CENTER_CROP);
        LinearLayout.LayoutParams mp = new LinearLayout.LayoutParams(dp(84), dp(62));
        mp.leftMargin = -dp(19); // 图标自带留白，让图形与文字左对齐
        form.addView(mark, mp);
        TextView title = text(problem == null ? "服务器地址" : "连接不上服务器", 30, Color.WHITE);
        title.setTypeface(null, Typeface.BOLD);
        add(title, 14);
        add(text(problem == null ? "默认地址在公司内外都能用，一般不需要修改。" : "检查手机网络后重试，或更换服务器地址。", 16, SOFT), 6);

        TextView label = text("地址", 14, SOFT);
        label.setTypeface(null, Typeface.BOLD);
        add(label, 30);
        input = new EditText(context);
        input.setText(shorten(current));
        input.setHint("qa.geonest.site");
        input.setSingleLine(true);
        input.setTextSize(17);
        input.setTextColor(Color.WHITE);
        input.setHintTextColor(0x8CFFFFFF);
        input.setHighlightColor(0x55FFFFFF);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setImeOptions(EditorInfo.IME_ACTION_GO);
        input.setPadding(dp(20), 0, dp(20), 0);
        input.setContentDescription("服务器地址");
        input.setOnFocusChangeListener((v, on) -> paintInput(on));
        input.setOnEditorActionListener((v, action, event) -> { submit(); return true; });
        paintInput(false);
        LinearLayout.LayoutParams ip = new LinearLayout.LayoutParams(-1, dp(56));
        ip.topMargin = dp(8);
        form.addView(input, ip);
        TextView tip = text("公司内网地址要带端口，例如 192.168.2.229:8000。更换后需要重新登录。", 14, SOFT);
        tip.setPadding(dp(4), 0, dp(4), 0);
        add(tip, 10);

        error = text("", 15, Color.WHITE);
        error.setBackground(shape(0xA63C0804, 16, 0));
        error.setPadding(dp(16), dp(11), dp(16), dp(11));
        error.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        add(error, 16);

        connect = button("", 0xFFFFFFFF, 0xFF8A2F05);
        connect.setOnClickListener(v -> submit());
        LinearLayout.LayoutParams cp = new LinearLayout.LayoutParams(-1, dp(56));
        cp.topMargin = dp(20);
        form.addView(connect, cp);
        TextView reset = button("恢复默认地址", 0, Color.WHITE);
        reset.setTypeface(null, Typeface.NORMAL);
        reset.setTextSize(15);
        reset.setOnClickListener(v -> { input.setText(shorten(MainActivity.DEFAULT_SERVER)); input.setSelection(input.length()); });
        LinearLayout.LayoutParams rp = new LinearLayout.LayoutParams(-1, dp(48));
        rp.topMargin = dp(8);
        form.addView(reset, rp);
        input.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int a, int b, int c) {}
            @Override public void onTextChanged(CharSequence s, int a, int b, int c) {}
            @Override public void afterTextChanged(Editable s) {
                error.setVisibility(GONE);
                reset.setVisibility(MainActivity.DEFAULT_SERVER.equals(ServerCheck.normalize(s.toString())) ? INVISIBLE : VISIBLE);
            }
        });
        reset.setVisibility(MainActivity.DEFAULT_SERVER.equals(current) ? INVISIBLE : VISIBLE);

        back = new FrameLayout(context);
        TextView arrow = text("‹", 30, Color.WHITE);
        arrow.setGravity(Gravity.CENTER);
        arrow.setIncludeFontPadding(false);
        arrow.setPadding(0, 0, dp(2), dp(5));
        back.addView(arrow, MainActivity.fill());
        back.setBackground(new RippleDrawable(ColorStateList.valueOf(0x40FFFFFF), shape(0x5C190C08, 22, 0), null));
        back.setContentDescription("返回");
        back.setOnClickListener(v -> onClose.run());
        back.setVisibility(onClose == null ? GONE : VISIBLE);
        addView(back, new FrameLayout.LayoutParams(dp(44), dp(44)));

        setBusy(false);
        showError(problem);
        setAlpha(0);
        animate().alpha(1).setDuration(220);
    }

    boolean canClose() { return onClose != null && !busy; }

    void close(Runnable done) {
        hideKeyboard();
        animate().alpha(0).setDuration(200).withEndAction(done);
    }

    void showError(String text) {
        setBusy(false);
        error.setText(text == null ? "" : text);
        error.setVisibility(text == null ? GONE : VISIBLE);
    }

    void setInsets(int top, int bottom) {
        int side = Math.max(dp(28), (getResources().getDisplayMetrics().widthPixels - dp(440)) / 2);
        form.setPadding(side, top + dp(64), side, bottom + dp(24));
        FrameLayout.LayoutParams p = (FrameLayout.LayoutParams) back.getLayoutParams();
        p.topMargin = top + dp(6);
        p.leftMargin = dp(10);
        back.setLayoutParams(p);
    }

    private void submit() {
        if (busy) return;
        String url = ServerCheck.normalize(input.getText().toString());
        if (url == null) { showError("地址不正确，例如 qa.geonest.site 或 192.168.2.229:8000"); return; }
        hideKeyboard();
        showError(null);
        setBusy(true);
        Handler main = new Handler(Looper.getMainLooper());
        new Thread(() -> {
            String problem = ServerCheck.test(url);
            main.post(() -> {
                if (!isAttachedToWindow()) return;
                if (problem == null) onSave.accept(url); else showError(problem);
            });
        }).start();
    }

    private void setBusy(boolean on) {
        busy = on;
        connect.setEnabled(!on);
        connect.setAlpha(on ? 0.75f : 1);
        connect.setText(on ? "正在连接" : onClose == null ? "重新连接" : "保存并连接");
        input.setEnabled(!on);
    }

    private void hideKeyboard() {
        ((InputMethodManager) getContext().getSystemService(Context.INPUT_METHOD_SERVICE)).hideSoftInputFromWindow(input.getWindowToken(), 0);
        input.clearFocus();
    }

    /** 默认协议不用显示，减少输入时的干扰。 */
    private static String shorten(String url) { return url.startsWith("https://") ? url.substring(8) : url; }

    private void paintInput(boolean focused) { input.setBackground(shape(GLASS, 28, focused ? 0xFFFFFFFF : 0x47FFFFFF)); }

    private int dp(int v) { return Math.round(v * getResources().getDisplayMetrics().density); }

    private void add(View v, int top) {
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(-1, ViewGroup.LayoutParams.WRAP_CONTENT);
        p.topMargin = dp(top);
        form.addView(v, p);
    }

    private TextView text(String value, int size, int color) {
        TextView t = new TextView(getContext());
        t.setText(value);
        t.setTextSize(size);
        t.setTextColor(color);
        t.setLineSpacing(0, 1.15f);
        return t;
    }

    private TextView button(String label, int color, int ink) {
        TextView b = text(label, 17, ink);
        b.setTypeface(null, Typeface.BOLD);
        b.setGravity(Gravity.CENTER);
        b.setBackground(new RippleDrawable(ColorStateList.valueOf(color == 0 ? 0x33FFFFFF : 0x22000000), color == 0 ? null : shape(color, 28, 0), shape(Color.WHITE, 28, 0)));
        b.setFocusable(true);
        b.setAccessibilityDelegate(new AccessibilityDelegate() {
            @Override public void onInitializeAccessibilityNodeInfo(View host, android.view.accessibility.AccessibilityNodeInfo info) {
                super.onInitializeAccessibilityNodeInfo(host, info);
                info.setClassName("android.widget.Button");
            }
        });
        return b;
    }

    private GradientDrawable shape(int color, int radius, int stroke) {
        GradientDrawable d = new GradientDrawable();
        d.setColor(color);
        d.setCornerRadius(dp(radius));
        if (stroke != 0) d.setStroke(Math.max(1, dp(1)), stroke);
        return d;
    }
}
