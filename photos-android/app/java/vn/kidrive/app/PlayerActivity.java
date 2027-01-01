package vn.kidrive.app;

import android.app.Activity;
import android.media.MediaPlayer;
import android.os.Bundle;
import android.view.Gravity;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.MediaController;
import android.widget.Toast;
import android.widget.VideoView;

public final class PlayerActivity extends Activity {
    private VideoView video;
    private int position;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        FrameLayout root = new FrameLayout(this);
        video = new VideoView(this);
        root.addView(video, new FrameLayout.LayoutParams(-1, -1, Gravity.CENTER));
        setContentView(root);
        MediaController mc = new MediaController(this);
        mc.setAnchorView(video);
        video.setMediaController(mc);
        video.setOnErrorListener(new MediaPlayer.OnErrorListener() {
            public boolean onError(MediaPlayer mp, int a, int b) {
                Toast.makeText(PlayerActivity.this, "Máy không phát được định dạng video này", Toast.LENGTH_LONG).show();
                finish();
                return true;
            }
        });
        video.setVideoURI(getIntent().getData());
        video.start();
    }

    @Override protected void onPause() { super.onPause(); position = video.getCurrentPosition(); video.pause(); }
    @Override protected void onResume() { super.onResume(); if (position > 0) { video.seekTo(position); video.start(); } }
}
