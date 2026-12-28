package com.mct.novellm;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Novellm アプリ版の最小シェル。
 * 画面は assets/www/index.html（単一ファイルWebアプリ）をWebViewで表示し、
 * AIプロバイダーへのHTTPはネイティブブリッジ経由で端末から直接送る（CORS回避）。
 * 原稿・APIキーは端末内のWebViewストレージにのみ保存され、Novellmのサーバーには送られない。
 */
public class MainActivity extends Activity {
    private WebView webView;
    private OpenCodeManager openCode;
    private final ExecutorService executor = Executors.newCachedThreadPool();
    private String pendingSaveText;
    private static final int REQ_SAVE_FILE = 1001;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        webView = new WebView(this);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        webView.setWebViewClient(new WebViewClient());
        openCode = new OpenCodeManager(this);
        webView.addJavascriptInterface(new Bridge(), "NovellmNative");
        // targetSdk 36 forces edge-to-edge; pad the WebView by the
        // status bar / display cutout / navigation bar insets so the
        // UI does not slide under the punch-hole camera.
        webView.setOnApplyWindowInsetsListener((v, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets bars = insets.getInsets(
                        WindowInsets.Type.statusBars()
                                | WindowInsets.Type.navigationBars()
                                | WindowInsets.Type.displayCutout());
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            } else {
                int left = insets.getSystemWindowInsetLeft();
                int top = insets.getSystemWindowInsetTop();
                int right = insets.getSystemWindowInsetRight();
                int bottom = insets.getSystemWindowInsetBottom();
                if (Build.VERSION.SDK_INT >= 28
                        && insets.getDisplayCutout() != null) {
                    android.view.DisplayCutout cutout = insets.getDisplayCutout();
                    left = Math.max(left, cutout.getSafeInsetLeft());
                    top = Math.max(top, cutout.getSafeInsetTop());
                    right = Math.max(right, cutout.getSafeInsetRight());
                    bottom = Math.max(bottom, cutout.getSafeInsetBottom());
                }
                v.setPadding(left, top, right, bottom);
            }
            return insets;
        });
        setContentView(webView);
        webView.requestApplyInsets();
        webView.loadUrl("file:///android_asset/www/editor/index.html");
    }

    @Override
    public void onBackPressed() {
        // Web側に画面遷移を任せる。戻れないときだけアプリを閉じる
        webView.evaluateJavascript(
            "window.__novellmBack ? window.__novellmBack() : false",
            value -> {
                if (!"true".equals(value)) {
                    finish();
                }
            });
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_SAVE_FILE && resultCode == RESULT_OK && data != null) {
            Uri uri = data.getData();
            if (uri != null && pendingSaveText != null) {
                try (OutputStream out = getContentResolver().openOutputStream(uri)) {
                    if (out != null) {
                        out.write(pendingSaveText.getBytes(StandardCharsets.UTF_8));
                    }
                    notifyJs("window.__novellmSaved && window.__novellmSaved(true)");
                } catch (Exception e) {
                    notifyJs("window.__novellmSaved && window.__novellmSaved(false)");
                }
            }
            pendingSaveText = null;
        }
    }

    private void notifyJs(String script) {
        runOnUiThread(() -> webView.evaluateJavascript(script, null));
    }

    public class Bridge {
        /**
         * HTTPリクエストを端末から直接送る。
         * 結果は window.__httpCb(id, status, bodyText) で返す。失敗時は status=0。
         */
        @JavascriptInterface
        public void http(final String id, final String method, final String url,
                         final String headersJson, final String body) {
            executor.execute(() -> {
                int status = 0;
                String responseBody = "";
                try {
                    HttpURLConnection conn =
                        (HttpURLConnection) new URL(url).openConnection();
                    conn.setRequestMethod(method);
                    conn.setConnectTimeout(30000);
                    conn.setReadTimeout(180000);
                    if (headersJson != null && !headersJson.isEmpty()) {
                        JSONObject headers = new JSONObject(headersJson);
                        Iterator<String> keys = headers.keys();
                        while (keys.hasNext()) {
                            String key = keys.next();
                            conn.setRequestProperty(key, headers.getString(key));
                        }
                    }
                    if (body != null && !body.isEmpty()) {
                        conn.setDoOutput(true);
                        try (OutputStream out = conn.getOutputStream()) {
                            out.write(body.getBytes(StandardCharsets.UTF_8));
                        }
                    }
                    status = conn.getResponseCode();
                    InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
                    if (in != null) {
                        StringBuilder sb = new StringBuilder();
                        try (BufferedReader reader = new BufferedReader(
                                new InputStreamReader(in, StandardCharsets.UTF_8))) {
                            String line;
                            while ((line = reader.readLine()) != null) {
                                sb.append(line).append('\n');
                            }
                        }
                        responseBody = sb.toString();
                    }
                } catch (Exception e) {
                    responseBody = String.valueOf(e.getMessage());
                }
                final int finalStatus = status;
                final String quoted = JSONObject.quote(responseBody);
                notifyJs("window.__httpCb && window.__httpCb("
                    + JSONObject.quote(id) + "," + finalStatus + "," + quoted + ")");
            });
        }

        /**
         * OpenCode搭載まわり。結果は window.__ocCb(id, ok, message) で返す。
         * セットアップ進捗は window.__ocProgress(percent, message)。
         */
        @JavascriptInterface
        public void ocStatus(final String id) {
            executor.execute(() -> {
                String msg = "{\"installed\":" + openCode.isInstalled()
                    + ",\"running\":" + openCode.isRunning()
                    + ",\"port\":" + OpenCodeManager.PORT + "}";
                notifyJs("window.__ocCb && window.__ocCb(" + JSONObject.quote(id)
                    + ",true," + JSONObject.quote(msg) + ")");
            });
        }

        @JavascriptInterface
        public void ocSetup(final String id) {
            executor.execute(() -> {
                try {
                    openCode.setup((percent, message) -> notifyJs(
                        "window.__ocProgress && window.__ocProgress(" + percent + ","
                            + JSONObject.quote(message) + ")"));
                    notifyJs("window.__ocCb && window.__ocCb(" + JSONObject.quote(id)
                        + ",true," + JSONObject.quote("セットアップ完了") + ")");
                } catch (Exception e) {
                    notifyJs("window.__ocCb && window.__ocCb(" + JSONObject.quote(id)
                        + ",false," + JSONObject.quote(String.valueOf(e.getMessage())) + ")");
                }
            });
        }

        @JavascriptInterface
        public void ocStart(final String id) {
            executor.execute(() -> {
                try {
                    openCode.startServer();
                    notifyJs("window.__ocCb && window.__ocCb(" + JSONObject.quote(id)
                        + ",true," + JSONObject.quote("起動しました") + ")");
                } catch (Exception e) {
                    notifyJs("window.__ocCb && window.__ocCb(" + JSONObject.quote(id)
                        + ",false," + JSONObject.quote(String.valueOf(e.getMessage())) + ")");
                }
            });
        }

        @JavascriptInterface
        public void ocStop() {
            openCode.stopServer();
        }

        /** テキストを他アプリへ共有する（書き出し用） */
        @JavascriptInterface
        public void shareText(String title, String text) {
            runOnUiThread(() -> {
                Intent intent = new Intent(Intent.ACTION_SEND);
                intent.setType("text/plain");
                intent.putExtra(Intent.EXTRA_SUBJECT, title);
                intent.putExtra(Intent.EXTRA_TEXT, text);
                startActivity(Intent.createChooser(intent, title));
            });
        }

        /** Storage Access Frameworkでファイルとして保存する（書き出し用） */
        @JavascriptInterface
        public void saveFile(String fileName, String text) {
            pendingSaveText = text;
            runOnUiThread(() -> {
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("text/plain");
                intent.putExtra(Intent.EXTRA_TITLE, fileName);
                startActivityForResult(intent, REQ_SAVE_FILE);
            });
        }
    }
}
