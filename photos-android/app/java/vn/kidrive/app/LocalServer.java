package vn.kidrive.app;

import android.content.res.AssetManager;
import android.graphics.Bitmap;
import android.net.Uri;
import android.webkit.WebResourceResponse;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.FileInputStream;
import java.io.InputStream;
import java.util.HashMap;
import java.util.Map;

/** Phục vụ giao diện, ảnh và model cho WebView. Mọi địa chỉ khác đều bị từ chối. */
final class LocalServer {
    static final String HOST = "appassets.androidplatform.net"; // tên miền Google dành riêng cho nội dung trong app
    static final String HOME = "https://" + HOST + "/index.html";
    private final AssetManager assets;
    private final Media media;
    private final ModelStore models;

    LocalServer(AssetManager a, Media m, ModelStore s) { assets = a; media = m; models = s; }

    WebResourceResponse handle(Uri u) {
        if (!"https".equals(u.getScheme()) || !HOST.equals(u.getHost())) return fail(403, "Forbidden");
        String path = u.getPath() == null ? "/" : u.getPath();
        try {
            if (path.startsWith("/thumb/")) return jpeg(media.thumb(path.substring(7), num(u, "s", 256)), 82);
            if (path.startsWith("/img/")) return jpeg(media.image(path.substring(5), num(u, "s", 1600)), 90);
            if (path.startsWith("/crop/")) {
                return jpeg(media.crop(path.substring(6), dec(u, "x"), dec(u, "y"), dec(u, "w"), dec(u, "h"),
                        num(u, "s", 160)), 86);
            }
            if (path.startsWith("/model/"))
                return ok("application/octet-stream", new FileInputStream(models.file(path.substring(7))), false);
            if (path.contains("..")) return fail(404, "Not Found");
            return ok(mime(path), assets.open("www" + path), false);
        } catch (OutOfMemoryError e) {
            return fail(507, "Out Of Memory");
        } catch (Exception e) {
            return fail(404, "Not Found");
        }
    }

    private static int num(Uri u, String k, int d) {
        String v = u.getQueryParameter(k);
        return v == null ? d : Math.max(16, Math.min(4096, Integer.parseInt(v)));
    }

    private static float dec(Uri u, String k) { return Float.parseFloat(u.getQueryParameter(k)); }

    private static WebResourceResponse jpeg(Bitmap b, int q) {
        ByteArrayOutputStream o = new ByteArrayOutputStream(65536);
        b.compress(Bitmap.CompressFormat.JPEG, q, o);
        return ok("image/jpeg", new ByteArrayInputStream(o.toByteArray()), true);
    }

    private static String mime(String p) {
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".js")) return "text/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".json")) return "application/json";
        if (p.endsWith(".wasm")) return "application/wasm";
        return "application/octet-stream";
    }

    private static WebResourceResponse ok(String mime, InputStream in, boolean cache) {
        Map<String, String> h = new HashMap<String, String>();
        h.put("Cache-Control", cache ? "private, max-age=86400" : "no-cache");
        return new WebResourceResponse(mime, mime.startsWith("text/") || mime.endsWith("json") ? "utf-8" : null, 200, "OK", h, in);
    }

    private static WebResourceResponse fail(int code, String why) {
        return new WebResourceResponse("text/plain", "utf-8", code, why, new HashMap<String, String>(),
                new ByteArrayInputStream(new byte[0]));
    }
}
