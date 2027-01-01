package vn.kidrive.app;

import android.content.Context;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

/** Tải gói tìm kiếm mô tả: tải tiếp được khi đứt mạng, kiểm tra kích thước và SHA-256. */
final class ModelStore {
    interface Progress { void on(String name, long done, long total); }

    private static final String BASE = "https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/main/onnx/";
    static final String[][] FILES = {
        {"clip-image.onnx", "vision_model_quantized.onnx"},
        {"clip-text.onnx", "text_model_quantized.onnx"},
    };
    private final File dir;
    private volatile boolean cancelled;

    ModelStore(Context c) {
        dir = new File(c.getFilesDir(), "models");
        dir.mkdirs();
    }

    File file(String name) throws IOException {
        for (String[] f : FILES) if (f[0].equals(name)) return new File(dir, name);
        throw new IOException("Không có gói " + name);
    }

    boolean ready() {
        for (String[] f : FILES) if (!new File(dir, f[0]).isFile()) return false;
        return true;
    }

    void cancel() { cancelled = true; }

    void remove() {
        cancelled = true;
        File[] all = dir.listFiles();
        if (all != null) for (File f : all) f.delete();
    }

    void download(Progress p) throws Exception {
        cancelled = false;
        for (String[] f : FILES) if (!new File(dir, f[0]).isFile()) fetch(f[0], BASE + f[1], p);
    }

    private void fetch(String name, String address, Progress p) throws Exception {
        File part = new File(dir, name + ".part");
        long have = part.length();
        URL url = new URL(address);
        String sha = null;
        HttpURLConnection c = null;
        for (int hop = 0; ; hop++) {
            if (hop > 5) throw new IOException("Máy chủ chuyển hướng quá nhiều lần");
            if (!"https".equals(url.getProtocol())) throw new IOException("Kết nối không an toàn");
            c = (HttpURLConnection) url.openConnection();
            c.setInstanceFollowRedirects(false);
            c.setConnectTimeout(20000);
            c.setReadTimeout(30000);
            c.setRequestProperty("Accept-Encoding", "identity");
            if (have > 0) c.setRequestProperty("Range", "bytes=" + have + "-");
            int code = c.getResponseCode();
            String tag = c.getHeaderField("X-Linked-Etag");
            if (tag != null && tag.replace("\"", "").matches("[0-9a-f]{64}")) sha = tag.replace("\"", "");
            if (code < 300 || code > 399) break;
            url = new URL(url, c.getHeaderField("Location"));
            c.disconnect();
        }
        int code = c.getResponseCode();
        if (code == 416) {
            part.delete();
            throw new IOException("File tải dở bị lỗi, hãy thử lại");
        }
        if (code != 200 && code != 206) throw new IOException("Máy chủ trả về lỗi " + code);
        if (code == 200) have = 0;
        long len = c.getContentLength();
        long total = len < 0 ? -1 : have + len;
        if (total > 0 && dir.getUsableSpace() < len + (50L << 20)) throw new IOException("Máy không đủ dung lượng trống");
        InputStream in = c.getInputStream();
        FileOutputStream out = new FileOutputStream(part, have > 0);
        try {
            byte[] buf = new byte[65536];
            long last = 0;
            int n;
            while ((n = in.read(buf)) > 0) {
                if (cancelled) throw new IOException("Đã dừng tải");
                out.write(buf, 0, n);
                have += n;
                long now = System.currentTimeMillis();
                if (now - last > 250) { last = now; p.on(name, have, total); }
            }
            out.getFD().sync();
        } finally {
            out.close();
            in.close();
            c.disconnect();
        }
        if (total > 0 && have != total) throw new IOException("Mất kết nối giữa chừng, hãy thử lại để tải tiếp");
        if (sha != null && !sha.equals(sha256(part))) {
            part.delete();
            throw new IOException("File tải về bị hỏng, hãy thử lại");
        }
        if (!part.renameTo(new File(dir, name))) throw new IOException("Không lưu được file");
        p.on(name, have, have);
    }

    private static String sha256(File f) throws Exception {
        MessageDigest d = MessageDigest.getInstance("SHA-256");
        InputStream in = new FileInputStream(f);
        try {
            byte[] b = new byte[65536];
            int n;
            while ((n = in.read(b)) > 0) d.update(b, 0, n);
        } finally { in.close(); }
        StringBuilder s = new StringBuilder();
        for (byte x : d.digest()) s.append(String.format("%02x", x));
        return s.toString();
    }
}
