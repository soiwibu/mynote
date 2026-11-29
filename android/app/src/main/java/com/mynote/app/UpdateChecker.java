package com.mynote.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/* Checks GitHub for a newer MyNote app shell. If there is one, offers to download it and opens
   Android's installer. The notes themselves never need this: the app loads the web version, which
   updates on its own. Only changes to the Android shell (new permissions etc.) need a new APK. */
final class UpdateChecker {
    static final String API = "https://api.github.com/repos/soiwibu/mynote/releases/latest";
    static final String APK = "https://github.com/soiwibu/mynote/releases/latest/download/MyNote.apk";

    static void check(Activity a) {
        new Thread(() -> {
            try {
                long mine = installedVersion(a);
                HttpURLConnection c = (HttpURLConnection) new URL(API).openConnection();
                c.setConnectTimeout(8000); c.setReadTimeout(8000);
                c.setRequestProperty("Accept", "application/vnd.github+json");
                if (c.getResponseCode() != 200) return;
                InputStream in = c.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[8192]; int n; while ((n = in.read(buf)) > 0) out.write(buf, 0, n); in.close();
                String tag = new JSONObject(out.toString("UTF-8")).optString("tag_name", "");
                long latest = Long.parseLong(tag.replaceAll("[^0-9]", "").isEmpty() ? "0" : tag.replaceAll("[^0-9]", ""));
                if (latest <= mine) return;
                SharedPreferences sp = a.getSharedPreferences("update", Context.MODE_PRIVATE);
                if (sp.getLong("skipped", 0) == latest && System.currentTimeMillis() - sp.getLong("skippedAt", 0) < 24L * 3600 * 1000) return;
                a.runOnUiThread(() -> offer(a, latest));
            } catch (Exception ignored) { }
        }).start();
    }

    @SuppressWarnings("deprecation")
    static long installedVersion(Context ctx) throws Exception {
        PackageInfo p = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
        return Build.VERSION.SDK_INT >= 28 ? p.getLongVersionCode() : p.versionCode;
    }

    static void offer(Activity a, long latest) {
        if (a.isFinishing()) return;
        new AlertDialog.Builder(a)
            .setTitle("Có bản MyNote mới")
            .setMessage("Bản này cập nhật phần ứng dụng trên điện thoại. Ghi chú của ông vẫn giữ nguyên. Bấm Cập nhật, tải xong thì bấm Cài đặt.")
            .setPositiveButton("Cập nhật", (d, w) -> download(a))
            .setNegativeButton("Để sau", (d, w) -> a.getSharedPreferences("update", Context.MODE_PRIVATE).edit().putLong("skipped", latest).putLong("skippedAt", System.currentTimeMillis()).apply())
            .show();
    }

    static void download(Activity a) {
        try {
            DownloadManager dm = (DownloadManager) a.getSystemService(Context.DOWNLOAD_SERVICE);
            DownloadManager.Request r = new DownloadManager.Request(Uri.parse(APK));
            r.setTitle("MyNote"); r.setDescription("Đang tải bản cập nhật");
            r.setMimeType("application/vnd.android.package-archive");
            r.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            r.setDestinationInExternalFilesDir(a, Environment.DIRECTORY_DOWNLOADS, "MyNote-" + System.currentTimeMillis() + ".apk");
            long id = dm.enqueue(r);
            Toast.makeText(a, "Đang tải bản cập nhật…", Toast.LENGTH_SHORT).show();
            BroadcastReceiver done = new BroadcastReceiver() {
                @Override
                public void onReceive(Context ctx, Intent i) {
                    if (i.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1) != id) return;
                    try { a.unregisterReceiver(this); } catch (Exception ignored) { }
                    Uri apk = dm.getUriForDownloadedFile(id);
                    if (apk == null) { openInBrowser(a); return; }
                    Intent inst = new Intent(Intent.ACTION_VIEW);
                    inst.setDataAndType(apk, "application/vnd.android.package-archive");
                    inst.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                    try { a.startActivity(inst); } catch (Exception e) { openInBrowser(a); }
                }
            };
            IntentFilter f = new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE);
            if (Build.VERSION.SDK_INT >= 33) a.registerReceiver(done, f, Context.RECEIVER_EXPORTED);
            else a.registerReceiver(done, f);
        } catch (Exception e) { openInBrowser(a); }
    }

    static void openInBrowser(Activity a) {
        try { a.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(APK))); } catch (Exception ignored) { }
    }
}
