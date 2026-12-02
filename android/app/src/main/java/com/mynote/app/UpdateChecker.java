package com.mynote.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.widget.ProgressBar;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/* Checks GitHub for a newer MyNote app shell. If there is one, offers to update: the app downloads
   the APK itself (with a progress bar) and hands it to Android's package installer. The notes never
   need this: the app loads the web version, which updates on its own. */
final class UpdateChecker {
    static final String API = "https://api.github.com/repos/soiwibu/mynote/releases/latest";
    /* security: the update is only ever downloaded from MyNote's own GitHub releases, over HTTPS */
    static final String RELEASES = "https://github.com/soiwibu/mynote/releases/download/";
    static final String APK = "https://github.com/soiwibu/mynote/releases/latest/download/MyNote.apk";
    /* the dated APK of the newest release (e.g. MyNote-2026-12-01_1430.apk), read from GitHub; APK is the fallback */
    static volatile String apkUrl = APK;
    static final String ACTION_DONE = "com.mynote.app.INSTALL_DONE";

    /* set when the person was sent to the "install unknown apps" screen; MainActivity.onResume continues */
    static boolean waitingForPermission;
    static File pendingApk;

    /* checks run at launch and again whenever the app comes back to the screen (at most every 10 minutes),
       because Android often keeps the app alive in the background instead of restarting it */
    private static long lastCheck;
    private static boolean busy;

    /* the page's "Kiểm tra cập nhật" button gets the outcome: found (the update dialog is showing), latest, busy or error */
    interface Result { void done(String state, long latest); }

    static void check(Activity a) { run(a, false, null); }

    /* asked for by the person: skips the 10-minute wait and the "Để sau" snooze */
    static void checkNow(Activity a, Result r) { run(a, true, r); }

    private static void run(Activity a, boolean force, Result r) {
        long now = System.currentTimeMillis();
        if (busy) { if (r != null) r.done("busy", 0); return; }
        if (!force && now - lastCheck < 10L * 60 * 1000) return;
        lastCheck = now;
        new Thread(() -> {
            String state = "error"; long found = 0;
            try {
                long mine = installedVersion(a);
                HttpURLConnection c = (HttpURLConnection) new URL(API).openConnection();
                c.setConnectTimeout(8000); c.setReadTimeout(8000);
                c.setRequestProperty("Accept", "application/vnd.github+json");
                if (c.getResponseCode() != 200) throw new Exception("HTTP " + c.getResponseCode());
                InputStream in = c.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[8192]; int n; while ((n = in.read(buf)) > 0) out.write(buf, 0, n); in.close();
                JSONObject rel = new JSONObject(out.toString("UTF-8"));
                String tag = rel.optString("tag_name", "");
                JSONArray assets = rel.optJSONArray("assets");
                if (assets != null) for (int i = 0; i < assets.length(); i++) {
                    JSONObject as = assets.optJSONObject(i); if (as == null) continue;
                    String nm = as.optString("name", ""), u = as.optString("browser_download_url", "");
                    if (nm.startsWith("MyNote-") && nm.endsWith(".apk") && u.startsWith(RELEASES)) { apkUrl = u; break; }
                }
                long latest = Long.parseLong(tag.replaceAll("[^0-9]", "").isEmpty() ? "0" : tag.replaceAll("[^0-9]", ""));
                found = latest;
                SharedPreferences sp = a.getSharedPreferences("update", Context.MODE_PRIVATE);
                if (latest <= mine) state = "latest";
                else if (!force && sp.getLong("skipped", 0) == latest && System.currentTimeMillis() - sp.getLong("skippedAt", 0) < 24L * 3600 * 1000) state = "skipped";
                else { state = "found"; a.runOnUiThread(() -> { if (!busy) offer(a, latest); }); }
            } catch (Exception ignored) { }
            if (r != null) { final String st = state; final long l = found; a.runOnUiThread(() -> r.done(st, l)); }
        }).start();
    }

    @SuppressWarnings("deprecation")
    static long installedVersion(Context ctx) throws Exception {
        PackageInfo p = ctx.getPackageManager().getPackageInfo(ctx.getPackageName(), 0);
        return Build.VERSION.SDK_INT >= 28 ? p.getLongVersionCode() : p.versionCode;
    }

    static void offer(Activity a, long latest) {
        if (a.isFinishing()) return;
        busy = true;
        new AlertDialog.Builder(a)
            .setOnDismissListener(d -> busy = false)
            .setTitle("Có bản MyNote mới")
            .setMessage("Bản này cập nhật phần ứng dụng trên điện thoại. Ghi chú của ông vẫn giữ nguyên. Bấm Cập nhật, tải xong thì bấm Cập nhật/Cài đặt lần nữa trên màn hình của Android.")
            .setPositiveButton("Cập nhật", (d, w) -> download(a))
            .setNegativeButton("Để sau", (d, w) -> a.getSharedPreferences("update", Context.MODE_PRIVATE).edit().putLong("skipped", latest).putLong("skippedAt", System.currentTimeMillis()).apply())
            .show();
    }

    /* downloads the APK into the app's cache, following GitHub's redirects, with a progress dialog */
    static void download(Activity a) {
        ProgressBar bar = new ProgressBar(a, null, android.R.attr.progressBarStyleHorizontal);
        bar.setIndeterminate(true); bar.setMax(100);
        int pad = (int) (20 * a.getResources().getDisplayMetrics().density);
        bar.setPadding(pad, pad, pad, pad);
        busy = true;
        AlertDialog dlg = new AlertDialog.Builder(a).setTitle("Đang tải bản cập nhật…").setView(bar).setCancelable(false).show();
        new Thread(() -> {
            File f = new File(a.getCacheDir(), "MyNote-update.apk");
            String err = null;
            try {
                String url = apkUrl; HttpURLConnection c = null;
                for (int hop = 0; hop < 6; hop++) {
                    if (!url.startsWith("https://")) throw new Exception("not https");
                    c = (HttpURLConnection) new URL(url).openConnection();
                    c.setInstanceFollowRedirects(false);
                    c.setConnectTimeout(15000); c.setReadTimeout(30000);
                    int code = c.getResponseCode();
                    if (code >= 300 && code < 400 && c.getHeaderField("Location") != null) { url = new URL(new URL(url), c.getHeaderField("Location")).toString(); c.disconnect(); continue; }
                    if (code != 200) throw new Exception("HTTP " + code);
                    break;
                }
                long total = c.getContentLengthLong(), got = 0;
                try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(f)) {
                    byte[] buf = new byte[65536]; int n; int last = -1;
                    while ((n = in.read(buf)) > 0) {
                        out.write(buf, 0, n); got += n;
                        if (total > 0) { int pct = (int) (got * 100 / total); if (pct != last) { last = pct; a.runOnUiThread(() -> { bar.setIndeterminate(false); bar.setProgress(pct); }); } }
                    }
                }
                if (got < 100000) throw new Exception("file too small");
            } catch (Exception e) { err = String.valueOf(e.getMessage()); }
            final String fErr = err;
            a.runOnUiThread(() -> {
                try { dlg.dismiss(); } catch (Exception ignored) { }
                busy = false;
                if (fErr != null) { failed(a, "Không tải được bản cập nhật (" + fErr + "). Kiểm tra mạng rồi thử lại."); return; }
                pendingApk = f; install(a);
            });
        }).start();
    }

    /* Android needs "install unknown apps" allowed for MyNote once; then the system installer takes over */
    static void install(Activity a) {
        File f = pendingApk; if (f == null || !f.exists()) return;
        if (!a.getPackageManager().canRequestPackageInstalls()) {
            waitingForPermission = true;
            Toast.makeText(a, "Bật “Cho phép từ nguồn này” cho MyNote, rồi bấm quay lại.", Toast.LENGTH_LONG).show();
            try { a.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + a.getPackageName()))); }
            catch (Exception e) { waitingForPermission = false; failed(a, "Không mở được phần cài đặt quyền cài ứng dụng."); }
            return;
        }
        try {
            PackageInstaller pi = a.getPackageManager().getPackageInstaller();
            PackageInstaller.SessionParams sp = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
            sp.setAppPackageName(a.getPackageName());
            int sid = pi.createSession(sp);
            try (PackageInstaller.Session s = pi.openSession(sid)) {
                try (InputStream in = new FileInputStream(f); OutputStream out = s.openWrite("MyNote.apk", 0, f.length())) {
                    byte[] buf = new byte[65536]; int n; while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                    s.fsync(out);
                }
                listen(a);
                int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
                Intent cb = new Intent(ACTION_DONE).setPackage(a.getPackageName());
                s.commit(PendingIntent.getBroadcast(a, sid, cb, flags).getIntentSender());
            }
        } catch (Exception e) { failed(a, "Không cài được bản cập nhật (" + e.getMessage() + ")."); }
    }

    static void onResume(Activity a) {
        if (!waitingForPermission) { check(a); return; }
        waitingForPermission = false;
        if (a.getPackageManager().canRequestPackageInstalls()) install(a);
        else failed(a, "Chưa bật quyền cài ứng dụng cho MyNote nên chưa cập nhật được.");
    }

    private static BroadcastReceiver receiver;
    static void listen(Activity a) {
        if (receiver != null) return;
        receiver = new BroadcastReceiver() {
            @Override
            @SuppressWarnings("deprecation")
            public void onReceive(Context ctx, Intent i) {
                int st = i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
                if (st == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                    Intent confirm = i.getParcelableExtra(Intent.EXTRA_INTENT);
                    if (confirm != null) { confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); try { a.startActivity(confirm); } catch (Exception e) { failed(a, "Không mở được màn hình cài đặt."); } }
                } else if (st != PackageInstaller.STATUS_SUCCESS && st != PackageInstaller.STATUS_FAILURE_ABORTED) {
                    failed(a, "Android không cài được bản cập nhật: " + i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE));
                }
            }
        };
        IntentFilter f = new IntentFilter(ACTION_DONE);
        if (Build.VERSION.SDK_INT >= 33) a.registerReceiver(receiver, f, Context.RECEIVER_NOT_EXPORTED);
        else a.registerReceiver(receiver, f);
    }

    /* last resort: offer the download page in the browser */
    static void failed(Activity a, String msg) {
        if (a.isFinishing()) return;
        new AlertDialog.Builder(a)
            .setTitle("Chưa cập nhật được")
            .setMessage(msg + "\n\nÔng có thể tải bản mới bằng trình duyệt rồi mở tệp MyNote-….apk mới nhất (tên có ngày giờ) để cài.")
            .setPositiveButton("Tải bằng trình duyệt", (d, w) -> openInBrowser(a))
            .setNegativeButton("Đóng", null)
            .show();
    }

    static void openInBrowser(Activity a) {
        try { a.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(apkUrl))); } catch (Exception ignored) { }
    }
}
