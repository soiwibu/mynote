package com.mynote.app;

import android.accounts.Account;
import android.accounts.AccountManager;
import android.app.Activity;
import android.content.Intent;
import android.content.IntentSender;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import com.google.android.gms.auth.api.identity.AuthorizationRequest;
import com.google.android.gms.auth.api.identity.AuthorizationResult;
import com.google.android.gms.auth.api.identity.Identity;
import com.google.android.gms.common.api.ApiException;
import com.google.android.gms.common.api.Scope;

import org.json.JSONObject;

import java.util.Arrays;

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
    private String pendingId, pendingEmail;
    static final int REQ_FILE = 51;
    private ValueCallback<Uri[]> fileCb;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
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
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        /* lets the page's "insert image" button open the phone's photo picker */
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams params) {
                if (fileCb != null) fileCb.onReceiveValue(null);
                fileCb = cb;
                Intent i = new Intent(Intent.ACTION_GET_CONTENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType("image/*");
                try { startActivityForResult(Intent.createChooser(i, "Chọn hình"), REQ_FILE); }
                catch (Exception e) { fileCb = null; cb.onReceiveValue(null); return false; }
                return true;
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if (HOST.equals(u.getHost())) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) { }
                return true;
            }

            @Override
            public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
                if (r.isForMainFrame()) v.loadDataWithBaseURL(null, OFFLINE, "text/html", "utf-8", null);
            }
        });
        web.addJavascriptInterface(new Bridge(), "MyNoteAndroid");
        setContentView(web);
        if (state != null) web.restoreState(state);
        else web.loadUrl(HOME);
        UpdateChecker.check(this);
    }

    /* Google sign-in for Drive. Google blocks its sign-in page inside a WebView, so the page asks
       the app, and the app uses Android's own account picker and Google authorization screen. */
    class Bridge {
        @JavascriptInterface
        public void addAccount(String id) { runOnUiThread(() -> chooseAccount(id)); }

        @JavascriptInterface
        public void getToken(String id, String email, boolean interactive) { runOnUiThread(() -> authorize(id, email, interactive)); }
    }

    private boolean onOurPage() {
        String u = web.getUrl();
        return u != null && HOST.equals(Uri.parse(u).getHost());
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
        js("window.__mynoteAuth(" + JSONObject.quote(id) + ",true," + JSONObject.quote(token) + "," + JSONObject.quote(email) + ")");
    }

    private void fail(String id, String code, String msg) {
        js("window.__mynoteAuth(" + JSONObject.quote(id) + ",false," + JSONObject.quote(code) + "," + JSONObject.quote(msg == null ? "" : msg) + ")");
    }

    private void js(String code) { web.evaluateJavascript("window.__mynoteAuth && " + code, null); }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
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
            if (!"\"1\"".equals(value)) finish();
        });
    }

}
