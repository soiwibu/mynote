package com.mynote.app;

import android.accounts.Account;
import android.accounts.AccountManager;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.IntentSender;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Base64;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.api.ApiException;
import com.google.android.gms.common.api.Scope;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

public class MainActivity extends Activity {
    static final String HOME = "https://soiwibu.github.io/mynote/";
    static final String HOST = "soiwibu.github.io";
    static final String OFFLINE =
        "<html><head><meta name='viewport' content='width=device-width,initial-scale=1'></head>"
      + "<body style='font-family:sans-serif;background:#ECEEF2;color:#1A1D23;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;text-align:center'>"
      + "<div style='padding:24px'><h2>Chưa có mạng</h2><p>Lần đầu mở MyNote cần có Internet. Sau đó app vẫn mở được khi không có mạng.</p>"
      + "<p><a href='" + HOME + "' style='display:inline-block;background:#2B54D9;color:#fff;padding:12px 22px;border-radius:12px;text-decoration:none;font-weight:bold'>Thử lại</a></p></div></body></html>";

    static final String DRIVE_SCOPE = "https://www.googleapis.com/auth/drive";
    static final int REQ_CHOOSE = 41, REQ_AUTH = 42;

    private WebView web;
    /* true only while MyNote's own page (https://soiwibu.github.io/...) is showing; the app's bridge refuses everything else */
    private volatile boolean trusted;
    private long pageGoneAt; // when the page's process was last lost (see onRenderProcessGone)

    static boolean isOurs(Uri u) {
        return u != null && "https".equalsIgnoreCase(u.getScheme()) && HOST.equalsIgnoreCase(u.getHost());
    }
    private String pendingId, pendingEmail;
    static final int REQ_FILE = 51, REQ_SAVE = 52;
    private ValueCallback<Uri[]> fileCb;
    private FileOutputStream saveOut;
    private String saveName, saveId;
    /* what this window was opened for ("Mở ở cửa sổ mới"): a payload the page reads from #win=...; null for a normal launch */
    static final String EXTRA_WIN = "com.mynote.app.WIN";
    private boolean extraWindow;
    /* payloads for windows MyNote itself is opening, kept inside the app: the new window's intent carries only a random
       token, so another app starting MyNote can't hand the page a payload MyNote never made */
    static final java.util.Map<String, String[]> WINS = new java.util.concurrent.ConcurrentHashMap<>();

    /* Split-screen pairs stay together. Each extra window has its own address (mynote-win://<token>) that names its task;
       the first window has none (""). A window remembers the window it was paired with. If it was hidden while split
       (Home button) and comes back full screen (e.g. from the MyNote icon), it brings its partner back beside it,
       as long as that window is still open. Closing either window (Back on the bookshelf) ends the pair. */
    static final String WIN_SCHEME = "mynote-win";
    private String partner;          // the paired window's id ("" = the first window), or null
    private boolean hiddenWhileSplit;
    private String myId() { Uri d = getIntent() == null ? null : getIntent().getData(); return d != null && WIN_SCHEME.equals(d.getScheme()) ? d.toString() : ""; }

    private void closeExport() { if (saveOut != null) try { saveOut.close(); } catch (Exception ignored) { } saveOut = null; }
    /* each window keeps its own temporary export file, so two windows saving at once don't mix their PDFs */
    private File exportTmp() { return new File(getCacheDir(), "export-" + getTaskId() + ".tmp"); }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        String token = getIntent() == null ? null : getIntent().getStringExtra(EXTRA_WIN);
        String[] got = token == null ? null : WINS.remove(token);
        String win = got == null ? null : got[0];
        if (got != null) partner = got[1];
        extraWindow = token != null;
        if (state != null) { partner = state.getString("mynote.partner", partner); hiddenWhileSplit = state.getBoolean("mynote.hiddenSplit", false); }
        makeWeb();
        if (state == null || web.restoreState(state) == null) web.loadUrl(homeUrl(win));
        UpdateChecker.check(this);
    }

    /* an extra window always says so (#win=, empty when there is nothing to open), or its page would take itself for the main window */
    private String homeUrl(String win) { return extraWindow ? HOME + "#win=" + (win != null && win.length() <= 8000 ? Uri.encode(win) : "") : HOME; }

    /* the WebView that shows MyNote's page, set up and on screen but with nothing loaded yet */
    private void makeWeb() {
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setTextZoom(100);
        /* security: the page only ever comes from https://soiwibu.github.io; the WebView may not open files on the
           phone, other apps' content, or mix in unencrypted http:// content */
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setAllowFileAccessFromFileURLs(false);
        s.setAllowUniversalAccessFromFileURLs(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setGeolocationEnabled(false);
        if (android.os.Build.VERSION.SDK_INT >= 26) s.setSafeBrowsingEnabled(true);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        /* lets the page's "insert image" and "open PDF" buttons open the phone's file picker, for the kind of file the page asks for */
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams params) {
                if (fileCb != null) fileCb.onReceiveValue(null);
                fileCb = cb;
                List<String> types = new ArrayList<>();
                for (String t : params.getAcceptTypes()) if (t != null && t.contains("/")) types.add(t.trim());
                Intent i = new Intent(Intent.ACTION_GET_CONTENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                boolean pdf = types.contains("application/pdf");
                if (types.isEmpty()) i.setType("image/*");
                else if (types.size() == 1) i.setType(types.get(0));
                else { i.setType("*/*"); i.putExtra(Intent.EXTRA_MIME_TYPES, types.toArray(new String[0])); }
                try { startActivityForResult(Intent.createChooser(i, pdf ? "Chọn tệp PDF" : "Chọn hình"), REQ_FILE); }
                catch (Exception e) { fileCb = null; cb.onReceiveValue(null); return false; }
                return true;
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if (isOurs(u)) return false;
                /* everything else opens outside MyNote, and only normal web links (no intent:, file:, javascript: …) */
                String sc = u.getScheme();
                if ("https".equalsIgnoreCase(sc) || "http".equalsIgnoreCase(sc) || "mailto".equalsIgnoreCase(sc)) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, u).addCategory(Intent.CATEGORY_BROWSABLE)); } catch (Exception ignored) { }
                }
                return true;
            }

            @Override
            public void onPageStarted(WebView v, String url, android.graphics.Bitmap icon) {
                trusted = url != null && isOurs(Uri.parse(url));
            }

            @Override
            public void doUpdateVisitedHistory(WebView v, String url, boolean reload) {
                trusted = url != null && isOurs(Uri.parse(url));
            }

            @Override
            public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (r.isForMainFrame()) v.loadDataWithBaseURL(null, OFFLINE, "text/html", "utf-8", null);
            }

            /* The page's own process was closed by Android (memory ran out) or crashed. Without this, Android closes the whole
               app; here the page just opens again. Twice within 10 seconds: let Android close it, so it can't go round forever. */
            @Override
            public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
                if (v != web) return true;
                long now = SystemClock.elapsedRealtime(); boolean again = pageGoneAt != 0 && now - pageGoneAt < 10_000; pageGoneAt = now;
                if (again) return false;
                trusted = false; fileCb = null; pendingId = pendingEmail = saveId = null;
                closeExport(); exportTmp().delete();
                makeWeb(); v.destroy(); web.loadUrl(homeUrl(null));
                return true;
            }
        });
        web.addJavascriptInterface(new Bridge(), "MyNoteAndroid");
        setContentView(web);
    }

    /* Google sign-in for Drive. Google blocks its sign-in page inside a WebView, so the page asks
       the app, and the app uses Android's own account picker and Google authorization screen. */
    class Bridge {
        /* for the page's version box: {"code":19,"name":"19 · 2026-12-01 15:30"} */
        @JavascriptInterface
        public String appVersion() {
            try {
                PackageInfo p = getPackageManager().getPackageInfo(getPackageName(), 0);
                JSONObject o = new JSONObject();
                o.put("code", UpdateChecker.installedVersion(MainActivity.this));
                o.put("name", p.versionName);
                return o.toString();
            } catch (Exception e) { return "{}"; }
        }

        /* Light / dark mode chosen inside the app: paint the status bar and navigation bar to match (no more light strips in dark mode). */
        @JavascriptInterface
        @SuppressWarnings("deprecation")
        public void setBars(boolean dark) {
            if (!trusted) return;
            runOnUiThread(() -> {
                int c = dark ? 0xFF131210 : 0xFFF5F2EB;
                getWindow().setStatusBarColor(c);
                getWindow().setNavigationBarColor(c);
                View d = getWindow().getDecorView();
                int f = d.getSystemUiVisibility();
                int light = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | (android.os.Build.VERSION.SDK_INT >= 26 ? View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR : 0);
                d.setSystemUiVisibility(dark ? (f & ~light) : (f | light));
            });
        }

        /* the page's "Kiểm tra cập nhật" button; the answer comes back as window.mynoteAppUpdate(state, latest) */
        @JavascriptInterface
        public void checkUpdate() {
            if (!trusted) return;
            runOnUiThread(() -> UpdateChecker.checkNow(MainActivity.this, (st, latest) ->
                js("window.mynoteAppUpdate&&window.mynoteAppUpdate('" + st + "'," + latest + ")")));
        }

        /* "Mở ở cửa sổ mới": starts another MyNote window next to this one (split screen when there is room).
           The payload only tells the new window's page what to open; it never leaves MyNote's own page. */
        @JavascriptInterface
        public boolean openWindow(String payload) {
            if (!trusted || payload == null || payload.length() > 8000) return false;
            runOnUiThread(() -> {
                String token = java.util.UUID.randomUUID().toString();
                WINS.put(token, new String[]{ payload, myId() });
                Uri addr = Uri.parse(WIN_SCHEME + "://" + token);
                partner = addr.toString();
                Intent i = new Intent(MainActivity.this, MainActivity.class).setData(addr).putExtra(EXTRA_WIN, token);
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_DOCUMENT | Intent.FLAG_ACTIVITY_MULTIPLE_TASK | Intent.FLAG_ACTIVITY_LAUNCH_ADJACENT);
                try { startActivity(i); } catch (Exception e) { toast("Không mở được cửa sổ mới."); }
            });
            return true;
        }

        @JavascriptInterface
        public void addAccount(String id) { if (!trusted) return; runOnUiThread(() -> chooseAccount(id)); }

        @JavascriptInterface
        public void getToken(String id, String email, boolean interactive) { if (!trusted) return; runOnUiThread(() -> authorize(id, email, interactive)); }

        /* "Save PDF to the phone": the page sends the file in pieces, then the app asks where to save it. */
        @JavascriptInterface
        public boolean saveBegin(String name) {
            if (!trusted) return false;
            try {
                closeExport();
                saveOut = new FileOutputStream(exportTmp());
                saveName = name; return true;
            } catch (Exception e) { saveOut = null; return false; }
        }

        @JavascriptInterface
        public boolean saveChunk(String b64) {
            if (!trusted) return false;
            try { saveOut.write(Base64.decode(b64, Base64.DEFAULT)); return true; } catch (Exception e) { return false; }
        }

        @JavascriptInterface
        public void saveEnd(String id, String mime) {
            if (!trusted) return;
            closeExport();
            runOnUiThread(() -> {
                if (saveId != null) saved(saveId, false, "canceled");
                saveId = id;
                Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType(mime == null || mime.isEmpty() ? "application/octet-stream" : mime);
                i.putExtra(Intent.EXTRA_TITLE, saveName == null ? "MyNote.pdf" : saveName);
                try { startActivityForResult(i, REQ_SAVE); }
                catch (Exception e) { saveId = null; saved(id, false, "no_picker"); }
            });
        }

        /* "Send to Claude": the page sends the PDF in pieces with saveBegin/saveChunk, then the app shares it
           straight to the Claude app (or the share menu if Claude is not installed), with the request on the clipboard. */
        @JavascriptInterface
        public void shareEnd(String mime, String text) {
            if (!trusted) return;
            closeExport();
            runOnUiThread(() -> share(mime, text));
        }
    }

    static final String CLAUDE_PKG = "com.anthropic.claude";

    private void share(String mime, String text) {
        File dir = new File(getCacheDir(), "share");
        /* clear out old shares, but leave ones from the last hour: another MyNote window may have just shared one */
        File[] old = dir.listFiles();
        long cut = System.currentTimeMillis() - 60L * 60 * 1000;
        if (old != null) for (File f : old) if (f.lastModified() < cut) f.delete();
        dir.mkdirs();
        String name = saveName == null || saveName.isEmpty() ? "MyNote.pdf" : saveName.replaceAll("[\\\\/:*?\"<>|]", " ").trim();
        File out = new File(dir, name);
        if (out.exists()) out.delete();
        if (!exportTmp().renameTo(out)) { toast("Không gửi được tệp."); return; }
        Uri uri = ShareProvider.uriFor(out);
        if (text != null && !text.isEmpty()) {
            ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
            if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("MyNote", text));
        }
        Intent i = new Intent(Intent.ACTION_SEND);
        i.setType(mime == null || mime.isEmpty() ? "application/pdf" : mime);
        i.putExtra(Intent.EXTRA_STREAM, uri);
        if (text != null && !text.isEmpty()) i.putExtra(Intent.EXTRA_TEXT, text);
        i.setClipData(ClipData.newUri(getContentResolver(), name, uri));
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        Intent claude = new Intent(i).setPackage(CLAUDE_PKG);
        try { startActivity(claude); return; } catch (ActivityNotFoundException ignored) { }
        try { startActivity(Intent.createChooser(i, "Gửi cho Claude")); }
        catch (Exception e) { toast("Máy chưa có app nào nhận được tệp PDF."); }
    }

    private void toast(String m) { Toast.makeText(this, m, Toast.LENGTH_LONG).show(); }

    private void saved(String id, boolean ok, String msg) {
        js("window.__mynoteSaved && window.__mynoteSaved(" + JSONObject.quote(id) + "," + ok + "," + JSONObject.quote(msg) + ")");
    }

    private void finishSave(int res, Intent data) {
        String id = saveId; saveId = null;
        if (id == null) return;
        File tmp = exportTmp();
        if (res != RESULT_OK || data == null || data.getData() == null) { tmp.delete(); saved(id, false, "canceled"); return; }
        Uri uri = data.getData();
        new Thread(() -> {
            boolean ok = false; String msg = "";
            try (InputStream in = new FileInputStream(tmp); OutputStream out = getContentResolver().openOutputStream(uri, "wt")) {
                byte[] buf = new byte[65536]; int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                ok = true;
            } catch (Exception e) { msg = "error " + e; }
            tmp.delete();
            final boolean fOk = ok; final String fMsg = msg;
            runOnUiThread(() -> saved(id, fOk, fMsg));
        }).start();
    }

    private boolean onOurPage() {
        String u = web == null ? null : web.getUrl();
        return u != null && isOurs(Uri.parse(u));
    }

    private void chooseAccount(String id) {
        if (!onOurPage()) return;
        if (pendingId != null) { fail(id, "busy", ""); return; }
        Intent i = AccountManager.newChooseAccountIntent(null, null, new String[]{"com.google"}, null, null, null, null);
        try { pendingId = id; startActivityForResult(i, REQ_CHOOSE); }
        catch (Exception e) { pendingId = null; fail(id, "auth_failed", String.valueOf(e.getMessage())); }
    }

    private void authorize(String id, String email, boolean interactive) {
        if (!onOurPage()) return;
        if (email == null || email.isEmpty()) { fail(id, "auth_failed", "no account"); return; }
        AuthorizationRequest req = AuthorizationRequest.builder()
            .setRequestedScopes(Arrays.asList(new Scope(DRIVE_SCOPE), new Scope("email"), new Scope("profile")))
            .setAccount(new Account(email, "com.google"))
            .build();
        Identity.getAuthorizationClient(this).authorize(req)
            .addOnSuccessListener(r -> {
                if (r.hasResolution()) {
                    if (!interactive) { fail(id, "need_login", email); return; }
                    if (pendingId != null && !pendingId.equals(id)) { fail(id, "busy", ""); return; }
                    try {
                        pendingId = id; pendingEmail = email;
                        startIntentSenderForResult(r.getPendingIntent().getIntentSender(), REQ_AUTH, null, 0, 0, 0);
                    } catch (IntentSender.SendIntentException e) { pendingId = null; fail(id, "auth_failed", String.valueOf(e.getMessage())); }
                } else ok(id, r.getAccessToken(), email);
            })
            .addOnFailureListener(e -> fail(id, "auth_failed", String.valueOf(e.getMessage())));
    }

    @Override
    @SuppressWarnings("deprecation")
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req == REQ_SAVE) { finishSave(res, data); return; }
        if (req == REQ_FILE) {
            ValueCallback<Uri[]> cb = fileCb; fileCb = null;
            if (cb != null) cb.onReceiveValue(res == RESULT_OK && data != null && data.getData() != null ? new Uri[]{ data.getData() } : null);
            return;
        }
        if (req != REQ_CHOOSE && req != REQ_AUTH) return;
        String id = pendingId, email = pendingEmail;
        pendingId = null; pendingEmail = null;
        if (id == null) return;
        if (req == REQ_CHOOSE) {
            String name = (res == RESULT_OK && data != null) ? data.getStringExtra(AccountManager.KEY_ACCOUNT_NAME) : null;
            if (name == null) { fail(id, "canceled", ""); return; }
            authorize(id, name, true);
            return;
        }
        if (res != RESULT_OK) { fail(id, "canceled", ""); return; }
        try {
            AuthorizationResult r = Identity.getAuthorizationClient(this).getAuthorizationResultFromIntent(data);
            ok(id, r.getAccessToken(), email);
        } catch (ApiException e) { fail(id, "auth_failed", String.valueOf(e.getMessage())); }
    }

    private void ok(String id, String token, String email) {
        if (token == null) { fail(id, "auth_failed", "no token"); return; }
        js("window.__mynoteAuth && window.__mynoteAuth(" + JSONObject.quote(id) + ",true," + JSONObject.quote(token) + "," + JSONObject.quote(email) + ")");
    }

    private void fail(String id, String code, String msg) {
        js("window.__mynoteAuth && window.__mynoteAuth(" + JSONObject.quote(id) + ",false," + JSONObject.quote(code) + "," + JSONObject.quote(msg == null ? "" : msg) + ")");
    }

    /* runs code in the page. An answer (sign-in, save, update check) can arrive after its window was closed: then there is no page */
    private void js(String code) { if (web != null) web.evaluateJavascript(code, null); }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        if (partner != null) out.putString("mynote.partner", partner);
        out.putBoolean("mynote.hiddenSplit", hiddenWhileSplit);
        web.saveState(out);
    }

    @Override
    protected void onResume() {
        super.onResume();
        UpdateChecker.onResume(this);
        if (hiddenWhileSplit) {
            hiddenWhileSplit = false;
            /* wait a moment: the system settles the window layout just after coming back */
            web.postDelayed(this::bringPartnerBack, 400);
        }
    }

    @Override
    protected void onStop() {
        super.onStop();
        if (isInMultiWindowMode() && !isFinishing()) hiddenWhileSplit = true;
    }

    private void bringPartnerBack() {
        if (isFinishing() || isInMultiWindowMode() || partner == null) return;
        if (!partnerOpen()) { partner = null; return; }
        Intent i = new Intent(this, MainActivity.class);
        if (partner.isEmpty()) i.setAction(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        else i.setData(Uri.parse(partner)).addFlags(Intent.FLAG_ACTIVITY_NEW_DOCUMENT);   // the same address finds that window's task again
        i.addFlags(Intent.FLAG_ACTIVITY_LAUNCH_ADJACENT);
        try { startActivity(i); } catch (Exception ignored) { }
    }

    /* is the paired window still open (still one of MyNote's tasks)? */
    private boolean partnerOpen() {
        try {
            android.app.ActivityManager am = (android.app.ActivityManager) getSystemService(ACTIVITY_SERVICE);
            for (android.app.ActivityManager.AppTask t : am.getAppTasks()) {
                android.app.ActivityManager.RecentTaskInfo info = t.getTaskInfo();
                if (info == null || info.taskId == getTaskId() || info.baseIntent == null) continue;
                Uri d = info.baseIntent.getData();
                String id = d != null && WIN_SCHEME.equals(d.getScheme()) ? d.toString() : "";
                if (id.equals(partner)) return true;
            }
        } catch (Exception ignored) { }
        return false;
    }

    /* the page goes away with its window, so a notebook it had open is free for the other windows at once */
    @Override
    protected void onDestroy() {
        if (web != null) { web.removeJavascriptInterface("MyNoteAndroid"); web.loadUrl("about:blank"); web.destroy(); web = null; }
        super.onDestroy();
    }

    @Override
    protected void onPause() {
        web.evaluateJavascript("window.__mynoteFlush && window.__mynoteFlush()", null);
        super.onPause();
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        web.evaluateJavascript("(window.__mynoteBack && window.__mynoteBack()) ? '1' : '0'", value -> {
            if (!"\"1\"".equals(value)) {
                /* an extra window closes for good; the MAIN (first) window is never closed: Back just sends it to the background */
                if (extraWindow) finishAndRemoveTask(); else moveTaskToBack(true);
            }
        });
    }

}
