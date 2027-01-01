package vn.kidrive.app;

import android.app.PendingIntent;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.Context;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Matrix;
import android.media.ExifInterface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.provider.MediaStore;
import android.util.Size;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Truy cập thư viện ảnh/video. Mã mục: "i<số>" là ảnh, "v<số>" là video. */
final class Media {
    private static final Uri IMAGES = MediaStore.Images.Media.EXTERNAL_CONTENT_URI;
    private static final Uri VIDEOS = MediaStore.Video.Media.EXTERNAL_CONTENT_URI;
    private final Context ctx;
    private final ContentResolver cr;

    Media(Context c) {
        ctx = c.getApplicationContext();
        cr = ctx.getContentResolver();
    }

    static Uri uri(String id) {
        if (!id.matches("[iv][0-9]{1,18}")) throw new IllegalArgumentException("Mã không hợp lệ");
        return ContentUris.withAppendedId(id.charAt(0) == 'v' ? VIDEOS : IMAGES, Long.parseLong(id.substring(1)));
    }

    static ArrayList<Uri> uris(JSONArray ids) throws JSONException {
        ArrayList<Uri> out = new ArrayList<Uri>();
        for (int i = 0; i < ids.length(); i++) out.add(uri(ids.getString(i)));
        return out;
    }

    JSONArray list(boolean trashed) throws Exception {
        JSONArray out = new JSONArray();
        query(false, trashed, out);
        query(true, trashed, out);
        return out;
    }

    private void query(boolean video, boolean trashed, JSONArray out) throws Exception {
        List<String> cols = new ArrayList<String>();
        cols.add("_id"); cols.add("_display_name"); cols.add("datetaken"); cols.add("date_modified");
        cols.add("_size"); cols.add("width"); cols.add("height"); cols.add("mime_type"); cols.add("bucket_display_name");
        // Video chỉ có cột orientation từ Android 10.
        boolean hasRot = !video || Build.VERSION.SDK_INT >= 29;
        if (hasRot) cols.add("orientation");
        if (video) cols.add("duration");
        String[] proj = cols.toArray(new String[0]);
        Uri base = video ? VIDEOS : IMAGES;
        Cursor c;
        if (trashed) {
            if (Build.VERSION.SDK_INT < 30) return;
            Bundle b = new Bundle();
            b.putInt("android:query-arg-match-trashed", 3); // MediaStore.MATCH_ONLY
            c = (Cursor) ContentResolver.class
                    .getMethod("query", Uri.class, String[].class, Bundle.class, CancellationSignal.class)
                    .invoke(cr, base, proj, b, null);
        } else {
            c = cr.query(base, proj, null, null, null);
        }
        if (c == null) return;
        try {
            int dur = c.getColumnIndex("duration"), rot = c.getColumnIndex("orientation");
            while (c.moveToNext()) {
                long modified = c.getLong(3) * 1000L, taken = c.isNull(2) ? 0 : c.getLong(2);
                int w = c.getInt(5), h = c.getInt(6);
                if (rot >= 0 && c.getInt(rot) % 180 != 0) { int t = w; w = h; h = t; }
                JSONArray r = new JSONArray();
                r.put((video ? "v" : "i") + c.getLong(0)).put(str(c, 1)).put(taken > 0 ? taken : modified)
                        .put(c.getLong(4)).put(w).put(h).put(str(c, 7)).put(str(c, 8))
                        .put(dur >= 0 ? c.getLong(dur) : 0).put(modified);
                out.put(r);
            }
        } finally {
            c.close();
        }
    }

    private static String str(Cursor c, int i) {
        String s = c.getString(i);
        return s == null ? "" : s;
    }

    Bitmap thumb(String id, int size) throws Exception {
        Uri u = uri(id);
        if (Build.VERSION.SDK_INT >= 29) {
            return (Bitmap) ContentResolver.class
                    .getMethod("loadThumbnail", Uri.class, Size.class, CancellationSignal.class)
                    .invoke(cr, u, new Size(size, size), null);
        }
        long n = ContentUris.parseId(u);
        Bitmap b = id.charAt(0) == 'v'
                ? MediaStore.Video.Thumbnails.getThumbnail(cr, n, MediaStore.Video.Thumbnails.MINI_KIND, null)
                : MediaStore.Images.Thumbnails.getThumbnail(cr, n, MediaStore.Images.Thumbnails.MINI_KIND, null);
        if (b == null) throw new FileNotFoundException(id);
        return id.charAt(0) == 'v' ? b : rotate(b, orientation(u));
    }

    /** Ảnh đã xoay đúng chiều, cạnh dài tối đa maxSide. */
    Bitmap image(String id, int maxSide) throws Exception {
        if (id.charAt(0) == 'v') return thumb(id, Math.min(maxSide, 1024));
        Uri u = uri(id);
        if (Build.VERSION.SDK_INT >= 28) return Decoder28.decode(cr, u, maxSide);
        BitmapFactory.Options o = new BitmapFactory.Options();
        o.inJustDecodeBounds = true;
        decode(u, o);
        int side = Math.max(o.outWidth, o.outHeight);
        if (side <= 0) throw new IOException("Không đọc được ảnh");
        o.inJustDecodeBounds = false;
        o.inSampleSize = 1;
        while (side / (o.inSampleSize * 2) >= maxSide) o.inSampleSize *= 2;
        Bitmap b = decode(u, o);
        if (b == null) throw new IOException("Không đọc được ảnh");
        float k = Math.min(1f, maxSide / (float) Math.max(b.getWidth(), b.getHeight()));
        if (k < 1f) {
            b = Bitmap.createScaledBitmap(b, Math.max(1, Math.round(b.getWidth() * k)),
                    Math.max(1, Math.round(b.getHeight() * k)), true);
        }
        return rotate(b, orientation(u));
    }

    Bitmap crop(String id, float x, float y, float w, float h, int size) throws Exception {
        float part = Math.max(0.02f, Math.max(w, h));
        Bitmap b = image(id, Math.min(2048, Math.round(size / part)));
        int bw = b.getWidth(), bh = b.getHeight();
        int cx = clamp(Math.round(x * bw), 0, bw - 1), cy = clamp(Math.round(y * bh), 0, bh - 1);
        int cw = clamp(Math.round(w * bw), 1, bw - cx), ch = clamp(Math.round(h * bh), 1, bh - cy);
        return Bitmap.createBitmap(b, cx, cy, cw, ch);
    }

    private static int clamp(int v, int lo, int hi) { return Math.max(lo, Math.min(hi, v)); }

    private Bitmap decode(Uri u, BitmapFactory.Options o) throws IOException {
        InputStream in = cr.openInputStream(u);
        if (in == null) throw new FileNotFoundException(u.toString());
        try { return BitmapFactory.decodeStream(in, null, o); } finally { in.close(); }
    }

    private int orientation(Uri u) {
        Cursor c = cr.query(u, new String[] {"orientation"}, null, null, null);
        if (c == null) return 0;
        try { return c.moveToFirst() ? c.getInt(0) : 0; } finally { c.close(); }
    }

    private static Bitmap rotate(Bitmap b, int deg) {
        if (deg % 360 == 0) return b;
        Matrix m = new Matrix();
        m.postRotate(deg);
        return Bitmap.createBitmap(b, 0, 0, b.getWidth(), b.getHeight(), m, true);
    }

    /** Toạ độ GPS trong EXIF, hoặc null. Cần quyền ACCESS_MEDIA_LOCATION từ Android 10. */
    JSONArray location(String id) throws Exception {
        if (id.charAt(0) == 'v') return null;
        Uri u = uri(id);
        if (Build.VERSION.SDK_INT >= 29) {
            if (ctx.checkSelfPermission("android.permission.ACCESS_MEDIA_LOCATION") != 0) return null;
            u = (Uri) MediaStore.class.getMethod("setRequireOriginal", Uri.class).invoke(null, u);
        }
        InputStream in = cr.openInputStream(u);
        if (in == null) return null;
        try {
            ExifInterface ex = ExifInterface.class.getConstructor(InputStream.class).newInstance(in);
            float[] ll = new float[2];
            if (!ex.getLatLong(ll) || (ll[0] == 0 && ll[1] == 0)) return null;
            return new JSONArray().put((double) ll[0]).put((double) ll[1]);
        } finally {
            in.close();
        }
    }

    /** Yêu cầu hệ thống (Android 11+) chuyển vào/khôi phục thùng rác; hệ thống tự hỏi người dùng. */
    PendingIntent trashRequest(Collection<Uri> uris, boolean trash) throws Exception {
        return (PendingIntent) MediaStore.class
                .getMethod("createTrashRequest", ContentResolver.class, Collection.class, boolean.class)
                .invoke(null, cr, uris, trash);
    }

    int deleteDirect(Collection<Uri> uris) {
        int n = 0;
        for (Uri u : uris) n += cr.delete(u, null, null);
        return n;
    }
}
