package com.omniqa.learning;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.database.Cursor;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.OpenableColumns;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.MimeTypeMap;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

/**
 * 学习 App 的外壳：全屏显示平台的 /mobile 页面。
 *
 * 页面一直铺到状态栏、挖孔和手势条下面，外壳只把这些区域的尺寸告诉页面（window.onInsets），
 * 由页面决定哪些内容要避开；软键盘由外壳让出位置。服务器设置和连接失败页见 ServerPanel。
 */
public class MainActivity extends Activity {
    static final String PREFS = "omniqa_settings";
    static final String SERVER_URL = "server_url";
    static final String DEFAULT_SERVER = "https://qa.geonest.site";
    private static final int ASK_NOTIFY = 7;
    private static final int PICK_FILE = 8;

    private FrameLayout root;
    private FrameLayout webHolder;
    private WebView webView;
    private ServerPanel panel;
    private View cover;
    private volatile String base;
    private volatile String insetText = "0,0,0,0";
    private volatile String pendingToken = "";
    /** 服务器上的页面还是旧版、不认识安全距离时，由外壳留出边距。 */
    private boolean oldPage;
    private boolean lightBars;
    private int[] insets = {0, 0, 0, 0, 0};
    private final Set<Long> opening = new HashSet<>();
    /** 页面在等的选文件结果。每次都必须回应，否则页面上的选择框以后都打不开。 */
    private ValueCallback<Uri[]> picking;
    /** 其他应用交来、还没有上传的电子书。页面在别的线程读名字。 */
    private volatile Uri shared;
    private volatile String sharedName = "";
    private volatile boolean useShared;

    @SuppressLint("UnspecifiedRegisterReceiverFlag") // 收的是系统下载广播，13 以下没有这个参数
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        fillScreen();
        base = prefs().getString(SERVER_URL, "");
        if (base.isEmpty()) base = DEFAULT_SERVER;

        root = new FrameLayout(this);
        root.setBackgroundColor(getColor(R.color.canvas));
        webHolder = new FrameLayout(this);
        root.addView(webHolder, fill());
        root.setOnApplyWindowInsetsListener((v, w) -> onInsets(w));
        setContentView(root);

        IntentFilter done = new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) registerReceiver(downloads, done, Context.RECEIVER_EXPORTED);
        else registerReceiver(downloads, done);

        String page = state != null ? state.getString("page") : takeShared(getIntent()) ? BOOKS : pageOf(getIntent());
        openWeb(page);
        Reminder.schedule(this);
    }

    private SharedPreferences prefs() { return getSharedPreferences(PREFS, MODE_PRIVATE); }

    static FrameLayout.LayoutParams fill() { return new FrameLayout.LayoutParams(-1, -1); }

    /* ── 全屏与安全区 ── */

    private void fillScreen() {
        Window w = getWindow();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams p = w.getAttributes();
            p.layoutInDisplayCutoutMode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
                ? WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS : WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            w.setAttributes(p);
        }
        w.setStatusBarColor(Color.TRANSPARENT);
        // 8.0 以前导航栏图标只能是白色，垫一层半透明底色
        w.setNavigationBarColor(Build.VERSION.SDK_INT >= Build.VERSION_CODES.O ? Color.TRANSPARENT : 0x66000000);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            w.setNavigationBarContrastEnforced(false);
            w.setStatusBarContrastEnforced(false);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) w.setDecorFitsSystemWindows(false);
        setBars(isDark());
    }

    private boolean isDark() {
        return (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
    }

    /** light 为真时状态栏用浅色图标（顶部是深色画面或深色模式）。底部图标只跟随深浅色模式。 */
    private void setBars(boolean light) {
        lightBars = light;
        boolean top = light || panel != null || cover != null;
        View decor = getWindow().getDecorView();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController c = decor.getWindowInsetsController();
            if (c == null) return;
            int s = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS, n = WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            c.setSystemBarsAppearance((top ? 0 : s) | (isDark() || panel != null || cover != null ? 0 : n), s | n);
        } else {
            int f = View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION;
            if (!top) f |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !isDark() && panel == null && cover == null) f |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            decor.setSystemUiVisibility(f);
        }
    }

    private WindowInsets onInsets(WindowInsets w) {
        int keyboard;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            Insets b = w.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            keyboard = w.getInsets(WindowInsets.Type.ime()).bottom;
            insets = new int[] {b.left, b.top, b.right, b.bottom, keyboard};
        } else {
            int bottom = w.getSystemWindowInsetBottom(), stable = w.getStableInsetBottom();
            keyboard = bottom > stable ? bottom : 0;
            insets = new int[] {w.getSystemWindowInsetLeft(), w.getSystemWindowInsetTop(), w.getSystemWindowInsetRight(), Math.min(bottom, stable), keyboard};
        }
        applyInsets();
        // 已经处理完，不再传给 WebView，避免新版 WebView 再让一次键盘
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.R ? WindowInsets.CONSUMED : w.consumeSystemWindowInsets();
    }

    private void applyInsets() {
        boolean typing = insets[4] > 0;
        float d = getResources().getDisplayMetrics().density;
        insetText = String.format(Locale.ROOT, "%.2f,%.2f,%.2f,%.2f", insets[1] / d, insets[2] / d, typing ? 0 : insets[3] / d, insets[0] / d);
        if (oldPage) webHolder.setPadding(insets[0], insets[1], insets[2], Math.max(insets[3], insets[4]));
        else webHolder.setPadding(0, 0, 0, insets[4]);
        if (panel != null) panel.setInsets(insets[1], Math.max(insets[3], insets[4]));
        js("window.onInsets&&onInsets('" + insetText + "')");
    }

    private void js(String code) { if (webView != null) webView.evaluateJavascript(code, null); }

    /* ── 页面 ── */

    private static String pageOf(Intent intent) {
        String p = intent == null ? null : intent.getStringExtra("page");
        return p != null && p.matches("/daily/\\d{1,9}|/health") ? p : null;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String page = takeShared(intent) ? BOOKS : pageOf(intent);
        if (page != null) js("location.hash='" + page + "';window.onSharedFile&&window.onSharedFile()");
    }

    private static final String BOOKS = "/steer/books";

    /** 收下微信等应用交来的电子书，到“书籍”页由用户确认后再上传。只接受其他应用提供的 content 地址。 */
    private boolean takeShared(Intent intent) {
        String action = intent == null ? null : intent.getAction();
        Uri file = Intent.ACTION_VIEW.equals(action) ? intent.getData() : Intent.ACTION_SEND.equals(action) ? (Uri) intent.getParcelableExtra(Intent.EXTRA_STREAM) : null;
        if (file == null) return false;
        String name = null;
        if (ContentResolver.SCHEME_CONTENT.equals(file.getScheme()) && !(file.getAuthority() + ".").startsWith(getPackageName() + "."))
            try (Cursor c = getContentResolver().query(file, new String[] {OpenableColumns.DISPLAY_NAME}, null, null, null)) {
                if (c != null && c.moveToFirst()) name = c.getString(0);
            } catch (RuntimeException error) { name = null; }
        if (!Rules.isBook(name)) { toast(name == null ? "没能读取这个文件，请重新打开一次" : "目前只支持 EPUB 格式的电子书"); return false; }
        sharedName = Rules.fileName(name);
        shared = file;
        return true;
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        String url = webView == null ? null : webView.getUrl();
        String page = url == null ? null : Uri.parse(url).getFragment();
        if (page != null && page.matches("[/a-z0-9]{1,60}")) out.putString("page", page);
    }

    private void dropWebView() {
        if (webView == null) return;
        finishPick(null);
        webView.stopLoading();
        webView.removeJavascriptInterface("AndroidApp");
        webHolder.removeAllViews();
        webView.destroy();
        webView = null;
    }

    private void dropCover() {
        if (cover == null) return;
        View old = cover;
        cover = null;
        old.animate().alpha(0).setDuration(260).withEndAction(() -> root.removeView(old));
        setBars(lightBars);
    }

    private void closePanel() {
        if (panel == null) return;
        ServerPanel old = panel;
        panel = null;
        old.close(() -> root.removeView(old));
        setBars(lightBars);
    }

    /** error 不为空时是连接失败页，为空时是从“我的”或登录页打开的设置。 */
    private void openPanel(String error) {
        if (panel != null) { panel.showError(error); return; }
        panel = new ServerPanel(this, base, error, error == null ? this::closePanel : null, url -> {
            if (!url.equals(base)) {
                Reminder.setToken(this, "");
                prefs().edit().putString(SERVER_URL, url).apply();
                base = url;
            }
            openWeb(null);
        });
        root.addView(panel, fill());
        panel.setInsets(insets[1], Math.max(insets[3], insets[4]));
        setBars(lightBars);
    }

    @SuppressLint({"SetJavaScriptEnabled", "JavascriptInterface"})
    private void openWeb(String page) {
        dropWebView();
        oldPage = false;
        if (cover == null && panel == null) {
            cover = ServerPanel.cover(this);
            root.addView(cover, fill());
        }
        setBars(isDark());
        applyInsets();
        webView = new WebView(this);
        WebView loading = webView;
        webView.setBackgroundColor(getColor(R.color.canvas));
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        webView.getSettings().setJavaScriptEnabled(true);
        webView.getSettings().setDomStorageEnabled(true);
        webView.setWebChromeClient(chrome);
        webView.addJavascriptInterface(new AppBridge(), "AndroidApp");
        webView.setWebViewClient(new WebViewClient() {
            private boolean failed;

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri target = request.getUrl();
                Uri server = Uri.parse(base);
                boolean sameOrigin = target.getScheme() != null && target.getScheme().equalsIgnoreCase(server.getScheme())
                    && target.getHost() != null && target.getHost().equalsIgnoreCase(server.getHost())
                    && target.getPort() == server.getPort();
                if (sameOrigin) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, target)); }
                catch (Exception error) { toast("没有能打开这个链接的应用"); }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) fail(view, ServerCheck.explain(error.getErrorCode()));
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                if (request.isForMainFrame() && response.getStatusCode() >= 400) fail(view, ServerCheck.httpText(response.getStatusCode()));
            }

            private void fail(WebView view, String text) {
                if (failed) return;
                failed = true;
                view.post(() -> {
                    if (loading != webView) return;
                    dropWebView();
                    openPanel(text);
                    dropCover();
                });
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (failed || loading != webView) return;
                view.evaluateJavascript("typeof window.onInsets", kind -> {
                    if (loading != webView) return;
                    oldPage = !"\"function\"".equals(kind);
                    applyInsets();
                    closePanel();
                    dropCover();
                });
            }
        });
        webHolder.addView(webView, fill());
        webView.loadUrl(base + "/mobile" + (page == null ? "" : "#" + page));
    }

    void toast(String text) { Toast.makeText(this, text, Toast.LENGTH_LONG).show(); }

    /* ── 附件 ── */

    /** 只下载学习附件，地址固定为已配置的服务器。 */
    private long download(String path, String name, String token) {
        if (!Rules.isFilePath(path) || token == null || !token.matches("[A-Za-z0-9._-]{1,4096}")) return -1;
        String safe = Rules.fileName(name);
        try {
            DownloadManager.Request request = new DownloadManager.Request(Uri.parse(base + path));
            request.addRequestHeader("Authorization", "Bearer " + token);
            request.setTitle(safe);
            String type = typeOf(safe);
            if (type != null) request.setMimeType(type);
            request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, safe);
            else request.setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, safe);
            return ((DownloadManager) getSystemService(DOWNLOAD_SERVICE)).enqueue(request);
        } catch (RuntimeException error) {
            return -1;
        }
    }

    private static String attachment(int id) { return "/learning/content-files/" + id + "/download"; }

    private static String typeOf(String name) {
        int dot = name.lastIndexOf('.');
        return dot < 0 ? null : MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substring(dot + 1).toLowerCase(Locale.ROOT));
    }

    private final BroadcastReceiver downloads = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            long id = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1);
            if (!opening.remove(id)) return;
            DownloadManager m = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
            Uri uri = m.getUriForDownloadedFile(id);
            if (uri == null) { toast("附件没有下载成功，请稍后重试"); return; }
            Intent view = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, m.getMimeTypeForDownloadedFile(id)).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            try { startActivity(view); } catch (RuntimeException error) { toast("手机上没有能打开这类文件的应用，文件已保存到“下载”"); }
        }
    };

    private final WebChromeClient chrome = new WebChromeClient() {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            finishPick(null);
            picking = callback;
            if (useShared && shared != null) { useShared = false; finishPick(new Uri[] {shared}); return true; }
            // 类型不在系统里限制：不少手机把 .md、.csv 认成别的类型会选不到，由页面和服务器检查
            Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
                .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
            try { startActivityForResult(pick, PICK_FILE); }
            catch (ActivityNotFoundException error) { finishPick(null); toast("手机上没有可以选文件的应用"); }
            return true;
        }
    };

    private void finishPick(Uri[] files) {
        ValueCallback<Uri[]> waiting = picking;
        picking = null;
        if (waiting != null) waiting.onReceiveValue(files);
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code != PICK_FILE) return;
        Uri[] files = null;
        if (result == RESULT_OK && data != null) {
            ClipData many = data.getClipData();
            if (many != null) {
                files = new Uri[many.getItemCount()];
                for (int i = 0; i < files.length; i++) files[i] = many.getItemAt(i).getUri();
            } else if (data.getData() != null) files = new Uri[] {data.getData()};
        }
        finishPick(files);
    }

    /* ── 给页面用的接口。只有已配置的服务器页面能调用 ── */

    public class AppBridge {
        @JavascriptInterface
        public String insets() { return insetText; }

        @JavascriptInterface
        public String version() { return BuildInfo.version(MainActivity.this); }

        @JavascriptInterface
        public void setBars(boolean light) { runOnUiThread(() -> MainActivity.this.setBars(light)); }

        @JavascriptInterface
        public void openSettings() { runOnUiThread(() -> openPanel(null)); }

        @JavascriptInterface
        public boolean downloadAttachment(int fileId, String name, String token) { return download(attachment(fileId), name, token) >= 0; }

        /** 下载后交给手机上能打开它的应用。 */
        @JavascriptInterface
        public boolean openAttachment(int fileId, String name, String token) { return openFile(attachment(fileId), name, token); }

        /** 1.3.0 起：页面据此显示“添加附件”。 */
        @JavascriptInterface
        public boolean canUpload() { return true; }

        /** 1.5.0 起：其他应用交来、还没有上传的电子书的文件名，没有时为空。 */
        @JavascriptInterface
        public String sharedFile() { return shared == null ? "" : sharedName; }

        /** 下一次选文件直接用收到的那一份。 */
        @JavascriptInterface
        public void useShared(boolean on) { useShared = on; }

        @JavascriptInterface
        public void dropShared() { shared = null; useShared = false; }

        @JavascriptInterface
        public boolean openFile(String path, String name, String token) {
            long id = download(path, name, token);
            if (id >= 0) runOnUiThread(() -> opening.add(id));
            return id >= 0;
        }

        @JavascriptInterface
        public boolean reminderOn() { return Reminder.isOn(MainActivity.this); }

        /** 登录或退出后更新后台检查用的登录凭据；没有打开提醒时不保存。 */
        @JavascriptInterface
        public void session(String token) { Reminder.setToken(MainActivity.this, token); }

        @JavascriptInterface
        public void setReminder(boolean on, String token) {
            runOnUiThread(() -> {
                if (!on) { Reminder.turnOff(MainActivity.this); return; }
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                    pendingToken = token;
                    requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, ASK_NOTIFY);
                } else reminderResult(Reminder.turnOn(MainActivity.this, token));
            });
        }
    }

    private void reminderResult(boolean on) { js("window.onReminder&&onReminder(" + on + ")"); }

    @Override
    public void onRequestPermissionsResult(int code, String[] names, int[] results) {
        if (code != ASK_NOTIFY) return;
        boolean ok = results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED;
        reminderResult(ok && Reminder.turnOn(this, pendingToken));
        pendingToken = "";
    }

    @Override
    public void onConfigurationChanged(Configuration config) {
        super.onConfigurationChanged(config);
        root.requestApplyInsets();
    }

    @Override
    public void onBackPressed() {
        if (panel != null && panel.canClose()) closePanel();
        else if (panel == null && webView != null && webView.canGoBack()) webView.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        unregisterReceiver(downloads);
        dropWebView();
        super.onDestroy();
    }
}
