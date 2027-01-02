package vn.kidrive.app;

import android.app.Activity;
import android.app.ActivityManager;
import android.app.PendingIntent;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import java.util.ArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

public final class MainActivity extends Activity {
    private static final int REQ_PERMISSION = 1, REQ_TRASH = 2;
    private final ExecutorService pool = Executors.newFixedThreadPool(3);
    private WebView web;
    private Media media;
    private ModelStore models;
    private LocalServer server;
    private String permissionCall, trashCall;
    private volatile boolean downloading;
    private boolean small;
    private String insets = "{}";
    /** Nội dung nằm dưới thanh trạng thái và thanh điều hướng; giao diện tự chừa chỗ. */
    private static final int EDGE = View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
            | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        media = new Media(this);
        models = new ModelStore(this);
        ActivityManager am = (ActivityManager) getSystemService(Context.ACTIVITY_SERVICE);
        small = am.isLowRamDevice() || am.getMemoryClass() < 192;
        server = new LocalServer(getAssets(), media, models, small ? 12 : 40);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        getWindow().getDecorView().setSystemUiVisibility(EDGE);
        createWeb();
    }

    private void createWeb() {
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setTextZoom(100);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.addJavascriptInterface(new Bridge(), "KD");
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                return server.handle(r.getUrl());
            }
            @Override public boolean shouldOverrideUrlLoading(WebView v, String url) {
                return !url.startsWith("https://" + LocalServer.HOST + "/");
            }
            // Máy yếu có thể bị hệ thống thu hồi bộ nhớ của WebView: dựng lại thay vì để app văng.
            public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
                v.destroy();
                if (v == web) { permissionCall = null; trashCall = null; createWeb(); }
                return true;
            }
        });
        if (!small) s.setOffscreenPreRaster(true);
        final FrameLayout root = new FrameLayout(this);
        root.addView(web, new FrameLayout.LayoutParams(-1, -1));
        root.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
            public WindowInsets onApplyWindowInsets(View v, WindowInsets in) {
                float d = getResources().getDisplayMetrics().density;
                int bottom = in.getSystemWindowInsetBottom();
                // Cao hơn hẳn thanh điều hướng thì đó là bàn phím: thu nhỏ trang thay vì để nó bị che.
                boolean keyboard = bottom > 140 * d;
                v.setPadding(in.getSystemWindowInsetLeft(), 0, in.getSystemWindowInsetRight(), keyboard ? bottom : 0);
                insets = "{top:" + in.getSystemWindowInsetTop() / d + ",bottom:" + (keyboard ? 0 : bottom / d) + ",keyboard:" + keyboard + "}";
                js("window.__kd&&__kd.event('insets'," + insets + ")");
                return in.consumeSystemWindowInsets();
            }
        });
        setContentView(root);
        root.requestApplyInsets();
        web.loadUrl(LocalServer.HOME);
    }

    private void js(final String code) {
        runOnUiThread(new Runnable() { public void run() { if (web != null) web.evaluateJavascript(code, null); } });
    }

    private void reply(String call, Object value) { js("__kd.ok(" + call + "," + (value == null ? "null" : value) + ")"); }

    private void fail(String call, Throwable t) {
        while (t.getCause() != null) t = t.getCause();
        String m = t.getMessage() == null ? t.getClass().getSimpleName() : t.getMessage();
        js("__kd.fail(" + call + "," + JSONObject.quote(m) + ")");
    }

    final class Bridge {
        /** call là số do giao diện cấp; kết quả trả qua __kd.ok / __kd.fail. */
        @JavascriptInterface public void call(int id, final String method, final String json) {
            final String call = String.valueOf(id);
            pool.execute(new Runnable() {
                public void run() {
                    try { dispatch(call, method, new JSONObject(json)); } catch (Throwable t) { fail(call, t); }
                }
            });
        }
    }

    private void dispatch(final String call, String method, final JSONObject a) throws Exception {
        switch (method) {
            case "info": reply(call, info()); break;
            case "list": server.forget(); reply(call, media.list(false)); break;
            case "listTrash": reply(call, media.list(true)); break;
            case "location": reply(call, media.location(a.getString("id"))); break;
            case "permission":
                runOnUiThread(new Runnable() { public void run() {
                    if (permissionCall != null) reply(permissionCall, JSONObject.quote(access()));
                    permissionCall = call;
                    requestPermissions(wanted(), REQ_PERMISSION);
                } });
                break;
            case "appSettings":
                startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())));
                reply(call, true);
                break;
            case "trash": trash(call, Media.uris(a.getJSONArray("ids")), a.getBoolean("on")); break;
            case "share": share(Media.uris(a.getJSONArray("ids"))); reply(call, true); break;
            case "edit": {
                Uri u = Media.uri(a.getString("id"));
                Intent i = new Intent(Intent.ACTION_EDIT).setDataAndType(u, "image/*")
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                startActivity(Intent.createChooser(i, "Chỉnh sửa bằng"));
                reply(call, true);
                break;
            }
            case "play":
                startActivity(new Intent(this, PlayerActivity.class).setData(Media.uri(a.getString("id"))));
                reply(call, true);
                break;
            case "server": {
                Uri u = Uri.parse(a.getString("url"));
                if (u.getHost() == null || !("http".equals(u.getScheme()) || "https".equals(u.getScheme())))
                    throw new IllegalArgumentException("Địa chỉ không hợp lệ");
                startActivity(new Intent(this, ServerActivity.class).setData(u));
                reply(call, true);
                break;
            }
            case "copy":
                ((ClipboardManager) getSystemService(CLIPBOARD_SERVICE))
                        .setPrimaryClip(ClipData.newPlainText("KiDrive", a.getString("text")));
                reply(call, true);
                break;
            case "theme": theme(a.getString("color"), a.getBoolean("light")); reply(call, true); break;
            case "insets": js("__kd.event('insets'," + insets + ")"); reply(call, true); break;
            case "haptic":
                runOnUiThread(new Runnable() { public void run() {
                    if (web != null) web.performHapticFeedback(a.optBoolean("strong") ? HapticFeedbackConstants.LONG_PRESS : HapticFeedbackConstants.CLOCK_TICK);
                } });
                reply(call, true);
                break;
            case "awake": awake(a.getBoolean("on")); reply(call, true); break;
            case "power": reply(call, power()); break;
            case "modelDownload": download(call); break;
            case "modelCancel": models.cancel(); reply(call, true); break;
            case "modelRemove": models.remove(); reply(call, true); break;
            default: throw new IllegalArgumentException("Không có lệnh " + method);
        }
    }

    private JSONObject info() throws Exception {
        ActivityManager am = (ActivityManager) getSystemService(Context.ACTIVITY_SERVICE);
        ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
        am.getMemoryInfo(mi);
        return new JSONObject().put("sdk", Build.VERSION.SDK_INT).put("device", Build.MANUFACTURER + " " + Build.MODEL)
                .put("ramMb", mi.totalMem >> 20).put("lowRam", am.isLowRamDevice())
                .put("cores", Runtime.getRuntime().availableProcessors())
                .put("access", access()).put("modelReady", models.ready()).put("canTrash", Build.VERSION.SDK_INT >= 30)
                .put("dark", (getResources().getConfiguration().uiMode & 0x30) == 0x20);
    }

    private JSONObject power() throws Exception {
        Intent b = registerReceiver(null, new android.content.IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        int level = b == null ? 100 : b.getIntExtra(BatteryManager.EXTRA_LEVEL, 100) * 100
                / Math.max(1, b.getIntExtra(BatteryManager.EXTRA_SCALE, 100));
        boolean plugged = b != null && b.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0;
        // Đơn vị của hệ thống là 1/10 độ C.
        int temp = b == null ? 0 : b.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0) / 10;
        return new JSONObject().put("level", level).put("plugged", plugged).put("temp", temp);
    }

    private static String[] wanted() {
        if (Build.VERSION.SDK_INT >= 34) return new String[] {"android.permission.READ_MEDIA_IMAGES",
                "android.permission.READ_MEDIA_VIDEO", "android.permission.READ_MEDIA_VISUAL_USER_SELECTED",
                "android.permission.ACCESS_MEDIA_LOCATION"};
        if (Build.VERSION.SDK_INT >= 33) return new String[] {"android.permission.READ_MEDIA_IMAGES",
                "android.permission.READ_MEDIA_VIDEO", "android.permission.ACCESS_MEDIA_LOCATION"};
        if (Build.VERSION.SDK_INT >= 30) return new String[] {"android.permission.READ_EXTERNAL_STORAGE",
                "android.permission.ACCESS_MEDIA_LOCATION"};
        if (Build.VERSION.SDK_INT == 29) return new String[] {"android.permission.READ_EXTERNAL_STORAGE",
                "android.permission.WRITE_EXTERNAL_STORAGE", "android.permission.ACCESS_MEDIA_LOCATION"};
        return new String[] {"android.permission.READ_EXTERNAL_STORAGE", "android.permission.WRITE_EXTERNAL_STORAGE"};
    }

    private boolean has(String p) { return checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED; }

    /** "full", "partial" (Android 14: chỉ một số ảnh) hoặc "none". */
    private String access() {
        boolean full = Build.VERSION.SDK_INT >= 33 ? has("android.permission.READ_MEDIA_IMAGES")
                : has("android.permission.READ_EXTERNAL_STORAGE");
        if (full) return "full";
        if (Build.VERSION.SDK_INT >= 34 && has("android.permission.READ_MEDIA_VISUAL_USER_SELECTED")) return "partial";
        return "none";
    }

    @Override public void onRequestPermissionsResult(int code, String[] p, int[] r) {
        if (code == REQ_PERMISSION && permissionCall != null) {
            reply(permissionCall, JSONObject.quote(access()));
            permissionCall = null;
        }
    }

    private void trash(final String call, final ArrayList<Uri> uris, final boolean on) throws Exception {
        if (Build.VERSION.SDK_INT < 30) {
            if (!on) throw new IllegalStateException("Cần Android 11 trở lên");
            reply(call, media.deleteDirect(uris) > 0);
            return;
        }
        final PendingIntent pi = media.trashRequest(uris, on);
        runOnUiThread(new Runnable() { public void run() {
            if (trashCall != null) { reply(call, false); return; }
            trashCall = call;
            try {
                startIntentSenderForResult(pi.getIntentSender(), REQ_TRASH, null, 0, 0, 0);
            } catch (Exception e) {
                trashCall = null;
                fail(call, e);
            }
        } });
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        if (code == REQ_TRASH && trashCall != null) {
            reply(trashCall, result == RESULT_OK);
            trashCall = null;
        }
    }

    private void share(ArrayList<Uri> uris) {
        boolean img = false, vid = false;
        for (Uri u : uris) if (u.getPath().contains("/video/")) vid = true; else img = true;
        Intent i = new Intent(uris.size() == 1 ? Intent.ACTION_SEND : Intent.ACTION_SEND_MULTIPLE);
        i.setType(img && vid ? "*/*" : vid ? "video/*" : "image/*");
        if (uris.size() == 1) i.putExtra(Intent.EXTRA_STREAM, uris.get(0));
        else i.putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris);
        ClipData clip = ClipData.newRawUri("", uris.get(0));
        for (int n = 1; n < uris.size(); n++) clip.addItem(new ClipData.Item(uris.get(n)));
        i.setClipData(clip);
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        startActivity(Intent.createChooser(i, "Chia sẻ"));
    }

    private void theme(final String color, final boolean light) {
        runOnUiThread(new Runnable() { public void run() {
            int c = Color.parseColor(color), f = EDGE;
            if (light) f |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            if (light && Build.VERSION.SDK_INT >= 26) f |= 0x10; // SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR
            getWindow().setStatusBarColor(Color.TRANSPARENT);
            // Android 7 không đổi được màu nút điều hướng, nên nền sáng phải có dải tối sau nút.
            getWindow().setNavigationBarColor(light && Build.VERSION.SDK_INT < 26 ? 0x66000000 : Color.TRANSPARENT);
            if (Build.VERSION.SDK_INT >= 29) try {
                android.view.Window.class.getMethod("setNavigationBarContrastEnforced", boolean.class).invoke(getWindow(), false);
            } catch (Exception ignored) { /* chỉ là chuyện màu sắc */ }
            getWindow().getDecorView().setSystemUiVisibility(f);
            web.setBackgroundColor(c);
        } });
    }

    private void awake(final boolean on) {
        runOnUiThread(new Runnable() { public void run() {
            if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        } });
    }

    private void download(String call) throws Exception {
        if (downloading) throw new IllegalStateException("Đang tải rồi");
        downloading = true;
        try {
            models.download(new ModelStore.Progress() {
                public void on(String name, long done, long total) {
                    js("__kd.event('model',{name:" + JSONObject.quote(name) + ",done:" + done + ",total:" + total + "})");
                }
            });
            reply(call, true);
        } finally {
            downloading = false;
        }
    }

    @Override public void onBackPressed() {
        web.evaluateJavascript("window.__kd&&__kd.back?__kd.back():false", new android.webkit.ValueCallback<String>() {
            public void onReceiveValue(String v) { if (!"true".equals(v)) moveTaskToBack(true); }
        });
    }

    @Override protected void onResume() { super.onResume(); web.onResume(); js("window.__kd&&__kd.event('resume',{})"); }
    @Override protected void onPause() { js("window.__kd&&__kd.event('pause',{})"); super.onPause(); }
    @Override protected void onDestroy() {
        pool.shutdownNow();
        models.cancel();
        WebView w = web;
        web = null;
        if (w != null) w.destroy();
        super.onDestroy();
    }
}
