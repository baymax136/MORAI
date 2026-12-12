package com.huivos.morai;

import android.content.Context;
import android.database.Cursor;
import android.media.MediaPlayer;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.system.ErrnoException;
import android.system.Os;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;

final class PetCustomAudio {
    private static final int MAX_BYTES = 10 * 1024 * 1024;
    private static final int MAX_DURATION_MS = 15_000;

    record Draft(File file, String name) { }

    static File savedFile(Context context) {
        return new File(context.getFilesDir(), "pet-reminder.audio");
    }

    static Draft read(Context context, Uri uri) throws IOException {
        File file = File.createTempFile("morai-pet-audio-", ".tmp", context.getCacheDir());
        try {
            try (InputStream input = context.getContentResolver().openInputStream(uri);
                 FileOutputStream output = new FileOutputStream(file)) {
                if (input == null) throw new IOException("无法读取所选音频。");
                byte[] buffer = new byte[32 * 1024];
                int total = 0;
                int read;
                while ((read = input.read(buffer)) != -1) {
                    total += read;
                    if (total > MAX_BYTES) throw new IOException("所选音频超过 10 MB。");
                    output.write(buffer, 0, read);
                }
            }
            int duration = duration(file);
            if (duration <= 0) throw new IOException("所选文件没有可播放的音频。");
            if (duration > MAX_DURATION_MS) throw new IOException("所选音频超过 15 秒。");
            return new Draft(file, displayName(context, uri));
        } catch (IOException | RuntimeException error) {
            file.delete();
            throw error;
        }
    }

    static void save(Context context, Draft draft, boolean remove) throws IOException {
        File saved = savedFile(context);
        if (draft != null) {
            try { Os.rename(draft.file().getPath(), saved.getPath()); }
            catch (ErrnoException error) { throw new IOException(error); }
        } else if (remove && saved.exists() && !saved.delete()) {
            throw new IOException("无法移除自定义音频。");
        }
    }

    private static int duration(File file) throws IOException {
        MediaPlayer player = new MediaPlayer();
        try (FileInputStream input = new FileInputStream(file)) {
            player.setDataSource(input.getFD());
            player.prepare();
            for (MediaPlayer.TrackInfo track : player.getTrackInfo()) {
                if (track.getTrackType() == MediaPlayer.TrackInfo.MEDIA_TRACK_TYPE_AUDIO) return player.getDuration();
            }
            return 0;
        } catch (IOException | RuntimeException error) {
            throw new IOException("无法播放所选音频，请选择手机支持的音频格式。", error);
        } finally {
            player.release();
        }
    }

    private static String displayName(Context context, Uri uri) {
        try (Cursor cursor = context.getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                String name = cursor.getString(0);
                if (name != null) {
                    name = name.replaceAll("[\\p{Cntrl}\\p{Cf}]", " ").trim();
                    if (!name.isEmpty()) return name.substring(0, Math.min(name.length(), 100));
                }
            }
        } catch (RuntimeException ignored) { }
        return "自定义音频";
    }
}
