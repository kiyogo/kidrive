package vn.kidrive.app;

import android.app.Activity;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Environment;
import android.view.View;
import android.webkit.DownloadListener;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

/** Mở giao diện máy chủ KiDrive của người dùng. WebView này không có cầu nối tới ảnh trong máy. */
public final class ServerActivity extends Activity {
    private WebView web;
    private String host;
    private ValueCallback<Uri[]> picking;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        final Uri home = getIntent().getData();
        host = home.getHost();
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        web.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView v, String url) {
                Uri u = Uri.parse(url);
                if (host.equals(u.getHost())) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (ActivityNotFoundException ignored) { }
                return true;
            }
            @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (!r.isForMainFrame()) return;
                Toast.makeText(ServerActivity.this, "Không kết nối được tới " + host + ". Điện thoại có cùng mạng Wi-Fi với máy chủ không?",
                        Toast.LENGTH_LONG).show();
                finish();
            }
            public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) { finish(); return true; }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
                if (picking != null) picking.onReceiveValue(null);
                picking = cb;
                Intent i = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
                        .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, p.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                try { startActivityForResult(i, 1); } catch (ActivityNotFoundException e) { picking = null; return false; }
                return true;
            }
        });
        web.setDownloadListener(new DownloadListener() {
            public void onDownloadStart(String url, String agent, String disposition, String mime, long size) {
                if (!host.equals(Uri.parse(url).getHost())) return;
                String name = URLUtil.guessFileName(url, disposition, mime);
                try {
                    ((DownloadManager) getSystemService(DOWNLOAD_SERVICE)).enqueue(new DownloadManager.Request(Uri.parse(url))
                            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                            .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name));
                    Toast.makeText(ServerActivity.this, "Đang tải " + name, Toast.LENGTH_SHORT).show();
                } catch (RuntimeException e) {
                    Toast.makeText(ServerActivity.this, "Không tải được file này", Toast.LENGTH_LONG).show();
                }
            }
        });
        web.setLayoutParams(new FrameLayout.LayoutParams(-1, -1));
        setContentView(web);
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
        web.loadUrl(home.toString());
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        if (picking == null) return;
        Uri[] out = null;
        if (result == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                out = new Uri[data.getClipData().getItemCount()];
                for (int i = 0; i < out.length; i++) out[i] = data.getClipData().getItemAt(i).getUri();
            } else if (data.getData() != null) {
                out = new Uri[] {data.getData()};
            }
        }
        picking.onReceiveValue(out);
        picking = null;
    }

    @Override public void onBackPressed() { if (web.canGoBack()) web.goBack(); else super.onBackPressed(); }
    @Override protected void onDestroy() { web.destroy(); super.onDestroy(); }
}
