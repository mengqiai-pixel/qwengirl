package com.qwengirl.zhixia;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.view.ViewGroup;
import android.webkit.GeolocationPermissions;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

public class MainActivity extends Activity {
    private static final String PREFS = "zhixia";
    private static final String KEY_URL = "server_url";
    private static final String KEY_ALLOW_HTTP = "allow_http";
    private static final String DEFAULT_URL = "";
    private static final int REQ_FILE = 1001;
    private static final int REQ_AUDIO = 1002;

    private WebView web;
    private ValueCallback<Uri[]> fileCallback;
    private PermissionRequest pendingPermission;
    private boolean dialogShowing = false;
    private int retryCount = 0;
    private boolean mainFrameHttpError = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        boolean debuggable = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        WebView.setWebContentsDebuggingEnabled(debuggable);
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setAllowFileAccessFromFileURLs(false);
        s.setAllowUniversalAccessFromFileURLs(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setSupportMultipleWindows(false);
        s.setGeolocationEnabled(false);
        s.setSaveFormData(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);
        s.setUserAgentString(s.getUserAgentString() + " ZhixiaApp/1.7");
        web.setBackgroundColor(Color.parseColor("#FAF5EC"));
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                String url = u.toString();
                String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase();
                if (scheme.equals("http") || scheme.equals("https")) {
                    if (!UrlPolicy.shouldBlockInWebView(url, serverHost(), allowHttp())) return false;
                    openExternal(url);
                    return true;
                }
                if (scheme.equals("mailto") || scheme.equals("tel")) {
                    openExternal(url);
                    return true;
                }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    if (retryCount < 2) {
                        retryCount++;
                        web.postDelayed(() -> web.reload(), 1500);
                        return;
                    }
                    retryCount = 0;
                    showServerDialog("连不上夏夏服务。\n\n请确认：\n1. 服务器上的程序在运行\n2. 手机网络正常\n3. 下面的地址是服务器地址（https:// 开头）", false);
                }
            }

            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, android.webkit.WebResourceResponse errorResponse) {
                if (request.isForMainFrame() && errorResponse != null && errorResponse.getStatusCode() >= 500) {
                    mainFrameHttpError = true;
                    if (retryCount < 8) {
                        retryCount++;
                        web.postDelayed(() -> web.reload(), 1200);
                    }
                }
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (!mainFrameHttpError) retryCount = 0;
                mainFrameHttpError = false;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (!UrlPolicy.isTrustedHost(UrlPolicy.hostOf(view.getUrl()), serverHost())) {
                    callback.onReceiveValue(null);
                    return true;
                }
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                try {
                    Intent i = params.createIntent();
                    i.addCategory(Intent.CATEGORY_OPENABLE);
                    startActivityForResult(i, REQ_FILE);
                    return true;
                } catch (Exception e) {
                    fileCallback = null;
                    callback.onReceiveValue(null);
                    return true;
                }
            }

            @Override
            public void onPermissionRequest(PermissionRequest request) {
                String origin = request.getOrigin() == null ? "" : request.getOrigin().toString();
                if (!UrlPolicy.isTrustedHost(UrlPolicy.hostOf(origin), serverHost())) {
                    request.deny();
                    return;
                }
                boolean wantsAudio = false;
                for (String r : request.getResources()) {
                    if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)) wantsAudio = true;
                }
                if (wantsAudio) {
                    pendingPermission = request;
                    if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                        request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                        pendingPermission = null;
                    } else {
                        requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_AUDIO);
                    }
                } else {
                    request.deny();
                }
            }

            @Override
            public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
                callback.invoke(origin, false, false);
            }

            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, android.os.Message resultMsg) {
                return false;
            }
        });
        setContentView(web);
        String saved = getServerUrl();
        if (saved.isEmpty()) {
            showServerDialog("首次使用：请填写你的服务器地址（https:// 开头）。\n\n本地调试可勾选「允许本地 HTTP 调试」，再填 http://127.0.0.1:3456 或 http://10.0.2.2:3456（配合 adb reverse）。", true);
        } else {
            web.loadUrl(saved);
        }
    }

    private String getServerUrl() {
        SharedPreferences sp = getSharedPreferences(PREFS, MODE_PRIVATE);
        String saved = sp.getString(KEY_URL, DEFAULT_URL);
        return saved == null ? "" : saved.trim();
    }

    private boolean allowHttp() {
        return getSharedPreferences(PREFS, MODE_PRIVATE).getBoolean(KEY_ALLOW_HTTP, false);
    }

    private String serverHost() {
        return UrlPolicy.hostOf(getServerUrl());
    }

    private void openExternal(String url) {
        if (!UrlPolicy.isExternalScheme(url)) return;
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
            i.addCategory(Intent.CATEGORY_BROWSABLE);
            startActivity(i);
        } catch (Exception ignored) {}
    }

    private String urlError(String raw, boolean allowHttp) {
        String s = raw == null ? "" : raw.trim().toLowerCase();
        if (s.startsWith("http://")) {
            if (!allowHttp) return "当前只允许 https:// 地址；本地调试请勾选「允许本地 HTTP 调试」并填写 http://127.0.0.1:3456 或 http://10.0.2.2:3456。";
            return "本地 HTTP 调试只允许 127.0.0.1 / localhost / 10.0.2.2，其他地址请用 https://。";
        }
        return "地址格式不对，请填写 https:// 开头的服务器地址（例如 https://your-server.example.com）。";
    }

    private void showServerDialog(String message, boolean firstRun) {
        if (dialogShowing || isFinishing()) return;
        dialogShowing = true;
        float density = getResources().getDisplayMetrics().density;
        int pad = (int) (20 * density);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(pad, pad / 2, pad, 0);
        final EditText input = new EditText(this);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        input.setHint("https://your-server.example.com");
        input.setText(getServerUrl());
        input.setSelectAllOnFocus(true);
        box.addView(input, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        final CheckBox allowHttpBox = new CheckBox(this);
        allowHttpBox.setText("允许本地 HTTP 调试（仅 127.0.0.1 / localhost / 10.0.2.2）");
        allowHttpBox.setChecked(allowHttp());
        box.addView(allowHttpBox, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        final TextView errorView = new TextView(this);
        errorView.setTextColor(Color.parseColor("#C0392B"));
        errorView.setVisibility(TextView.GONE);
        box.addView(errorView, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        AlertDialog.Builder builder = new AlertDialog.Builder(this)
                .setTitle("夏夏 · 服务器地址")
                .setMessage(message)
                .setView(box)
                .setCancelable(!firstRun)
                .setPositiveButton("保存并打开", null);
        if (!firstRun) builder.setNegativeButton("取消", (d, w) -> dialogShowing = false);
        final AlertDialog dialog = builder.create();
        dialog.setOnShowListener(d -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
            String raw = input.getText().toString().trim();
            boolean allow = allowHttpBox.isChecked();
            String url = UrlPolicy.normalizeServerUrl(raw, allow);
            if (url == null) {
                errorView.setText(urlError(raw, allow));
                errorView.setVisibility(TextView.VISIBLE);
                return;
            }
            getSharedPreferences(PREFS, MODE_PRIVATE).edit().putString(KEY_URL, url).putBoolean(KEY_ALLOW_HTTP, allow).apply();
            dialogShowing = false;
            dialog.dismiss();
            retryCount = 0;
            web.loadUrl(url);
        }));
        dialog.setOnDismissListener(d -> dialogShowing = false);
        dialog.show();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE) {
            if (fileCallback != null) {
                Uri[] result = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
                fileCallback.onReceiveValue(result);
                fileCallback = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        if (requestCode == REQ_AUDIO && pendingPermission != null) {
            if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                pendingPermission.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
            } else {
                pendingPermission.deny();
                Toast.makeText(this, "需要麦克风权限才能语音输入", Toast.LENGTH_SHORT).show();
            }
            pendingPermission = null;
            return;
        }
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
    }

    @Override
    public void onBackPressed() {
        if (web != null && web.canGoBack()) {
            web.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        if (web != null) {
            web.loadUrl("about:blank");
            web.destroy();
        }
        super.onDestroy();
    }
}
