package vn.kidrive.app;

import android.content.ContentResolver;
import android.graphics.Bitmap;
import android.graphics.ImageDecoder;
import android.net.Uri;
import java.io.IOException;

/** Tách riêng để máy Android 7/8 không phải nạp lớp ImageDecoder. Tự xoay theo EXIF. */
final class Decoder28 {
    static Bitmap decode(ContentResolver cr, Uri uri, final int maxSide) throws IOException {
        return ImageDecoder.decodeBitmap(ImageDecoder.createSource(cr, uri),
                new ImageDecoder.OnHeaderDecodedListener() {
                    public void onHeaderDecoded(ImageDecoder d, ImageDecoder.ImageInfo info, ImageDecoder.Source s) {
                        d.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
                        int w = info.getSize().getWidth(), h = info.getSize().getHeight();
                        float k = Math.min(1f, maxSide / (float) Math.max(w, h));
                        d.setTargetSize(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
                    }
                });
    }
}
