package com.qwengirl.zhixia;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.util.Base64;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Bundle;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.util.ArrayList;

public class MainActivity extends Activity {
    private static final String PREFS = "zhixia";
    private static final String KEY_URL = "server_url";
    private static final String KEY_ALLOW_HTTP = "allow_http";
    private static final String DEFAULT_URL = "";
    private static final int REQ_FILE = 1001;
    private static final int REQ_AUDIO = 1002;
    private static final int REQ_SPEECH = 1003;
    private static final int RECORD_RATE = 16000;

    private WebView web;
    private LinearLayout offlineView;
    private TextView offlineHint;
    private ValueCallback<Uri[]> fileCallback;
    private PermissionRequest pendingPermission;
    private boolean dialogShowing = false;
    private int retryCount = 0;
    private boolean mainFrameHttpError = false;
    private boolean loadFailed = false;
    private ConnectivityManager.NetworkCallback networkCallback;
    private SpeechRecognizer recognizer;
    private boolean pendingVoiceStart = false;
    private int clientRetries = 0;
    private boolean fallbackTried = false;
    private boolean voiceActive = false;
    private AudioRecord audioRecord;
    private Thread recordThread;
    private volatile boolean recording = false;
    private ByteArrayOutputStream recordBuf;
    private boolean pendingRecordStart = false;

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
        s.setUserAgentString(s.getUserAgentString() + " ZhixiaApp/1.12");
        web.setBackgroundColor(Color.parseColor("#FAF5EC"));
        web.addJavascriptInterface(new VoiceBridge(this), "ZhixiaNative");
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
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                hideOffline();
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    loadFailed = true;
                    if (!isNetworkAvailable()) {
                        showOffline("网络已断开，恢复后会自动重连");
                        return;
                    }
                    if (retryCount < 2) {
                        retryCount++;
                        showOffline("连接失败，正在重试…");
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
                loadFailed = false;
                hideOffline();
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
        FrameLayout root = new FrameLayout(this);
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        offlineView = buildOfflineView();
        root.addView(offlineView, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);
        registerNetworkCallback();
        String saved = getServerUrl();
        if (saved.isEmpty()) {
            showServerDialog("首次使用：请填写你的服务器地址（https:// 开头）。\n\n本地调试可勾选「允许本地 HTTP 调试」，再填 http://127.0.0.1:3456 或 http://10.0.2.2:3456（配合 adb reverse）。", true);
        } else if (!isNetworkAvailable()) {
            loadFailed = true;
            showOffline("网络已断开，恢复后会自动重连");
        } else {
            web.loadUrl(saved);
        }
    }

    private LinearLayout buildOfflineView() {
        float density = getResources().getDisplayMetrics().density;
        int pad = (int) (28 * density);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setBackgroundColor(Color.parseColor("#FAF5EC"));
        box.setPadding(pad, pad, pad, pad);
        box.setClickable(true);
        box.setVisibility(View.GONE);
        TextView title = new TextView(this);
        title.setText("网络已断开");
        title.setTextSize(19);
        title.setTextColor(Color.parseColor("#2F2A26"));
        title.setGravity(Gravity.CENTER);
        box.addView(title);
        offlineHint = new TextView(this);
        offlineHint.setText("恢复网络后会自动重连");
        offlineHint.setTextSize(14);
        offlineHint.setTextColor(Color.parseColor("#8A7F75"));
        offlineHint.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams hintLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        hintLp.topMargin = (int) (10 * density);
        box.addView(offlineHint, hintLp);
        Button retry = new Button(this);
        retry.setText("重试");
        retry.setAllCaps(false);
        retry.setOnClickListener(v -> retryLoad());
        LinearLayout.LayoutParams btnLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        btnLp.topMargin = (int) (18 * density);
        box.addView(retry, btnLp);
        return box;
    }

    private void showOffline(String hint) {
        if (offlineView == null) return;
        offlineHint.setText(hint);
        offlineView.setVisibility(View.VISIBLE);
    }

    private void hideOffline() {
        if (offlineView != null) offlineView.setVisibility(View.GONE);
    }

    private boolean isNetworkAvailable() {
        ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
        if (cm == null) return true;
        Network n = cm.getActiveNetwork();
        if (n == null) return false;
        NetworkCapabilities caps = cm.getNetworkCapabilities(n);
        return caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
    }

    private void registerNetworkCallback() {
        ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
        if (cm == null) return;
        networkCallback = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(Network network) {
                runOnUiThread(() -> {
                    if ((loadFailed || (offlineView != null && offlineView.getVisibility() == View.VISIBLE)) && !getServerUrl().isEmpty()) {
                        retryCount = 0;
                        offlineHint.setText("网络已恢复，正在重连…");
                        web.loadUrl(getServerUrl());
                    }
                });
            }

            @Override
            public void onLost(Network network) {
                runOnUiThread(() -> {
                    loadFailed = true;
                    showOffline("网络已断开，恢复后会自动重连");
                });
            }
        };
        try { cm.registerDefaultNetworkCallback(networkCallback); } catch (Exception ignored) {}
    }

    private void retryLoad() {
        if (getServerUrl().isEmpty()) {
            showServerDialog("首次使用：请填写你的服务器地址（https:// 开头）。", true);
            return;
        }
        if (!isNetworkAvailable()) {
            showOffline("还没有网络，请打开网络后再试");
            return;
        }
        retryCount = 0;
        offlineHint.setText("正在重连…");
        web.loadUrl(getServerUrl());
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
            loadFailed = false;
            web.loadUrl(url);
        }));
        dialog.setOnDismissListener(d -> dialogShowing = false);
        dialog.show();
    }

    /* 网页里的语音输入：WebView 不支持 Web Speech API，这里用系统 SpeechRecognizer 兜底。
     * 注意：这个类必须是 public static（WebView 用反射调用 @JavascriptInterface 方法，私有内部类会静默失败） */
    public static final class VoiceBridge {
        private final MainActivity activity;

        VoiceBridge(MainActivity activity) {
            this.activity = activity;
        }

        @JavascriptInterface
        public String ping() {
            return "zhixia-bridge";
        }

        @JavascriptInterface
        public String version() {
            return "1.12";
        }

        @JavascriptInterface
        public boolean voiceReady() {
            try { return SpeechRecognizer.isRecognitionAvailable(activity); } catch (Exception e) { return false; }
        }

        @JavascriptInterface
        public void startVoiceInput() {
            activity.runOnUiThread(activity::startVoiceInputFromJs);
        }

        @JavascriptInterface
        public void stopVoiceInput() {
            activity.runOnUiThread(activity::stopVoiceInputFromJs);
        }

        @JavascriptInterface
        public void startRecord() {
            activity.runOnUiThread(activity::startNativeRecordFromJs);
        }

        @JavascriptInterface
        public void stopRecord() {
            activity.runOnUiThread(activity::stopNativeRecordFromJs);
        }
    }

    /* 原生录音兜底：AudioRecord 录 16k 单声道 PCM16，结束后 base64 回传网页去走 /api/asr */
    private void startNativeRecordFromJs() {
        jsRecStart();
        if (!UrlPolicy.isTrustedHost(UrlPolicy.hostOf(web.getUrl()), serverHost())) {
            jsRecError("not-allowed");
            return;
        }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            pendingRecordStart = true;
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_AUDIO);
            return;
        }
        startNativeRecord();
    }

    private void startNativeRecord() {
        stopNativeRecord(false);
        try {
            int minBuf = AudioRecord.getMinBufferSize(RECORD_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT);
            if (minBuf <= 0) minBuf = 3200;
            audioRecord = new AudioRecord(MediaRecorder.AudioSource.MIC, RECORD_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, Math.max(minBuf, 3200) * 2);
            if (audioRecord.getState() != AudioRecord.STATE_INITIALIZED) {
                audioRecord.release();
                audioRecord = null;
                jsRecError("无法初始化录音");
                return;
            }
            recordBuf = new ByteArrayOutputStream();
            recording = true;
            audioRecord.startRecording();
            final AudioRecord ar = audioRecord;
            recordThread = new Thread(() -> {
                byte[] buf = new byte[3200];
                long start = System.currentTimeMillis();
                while (recording) {
                    int n;
                    try { n = ar.read(buf, 0, buf.length); } catch (Exception e) { break; }
                    if (n > 0) recordBuf.write(buf, 0, n);
                    if (System.currentTimeMillis() - start > 20000) break;
                }
                runOnUiThread(() -> { if (recording) stopNativeRecordFromJs(); });
            }, "zhixia-record");
            recordThread.start();
        } catch (Exception e) {
            recording = false;
            if (audioRecord != null) { try { audioRecord.release(); } catch (Exception ignored) {} audioRecord = null; }
            jsRecError("录音启动失败：" + e.getClass().getSimpleName());
        }
    }

    private void stopNativeRecordFromJs() {
        if (!recording && audioRecord == null && recordBuf == null) return;
        stopNativeRecord(true);
    }

    private void stopNativeRecord(boolean sendResult) {
        recording = false;
        AudioRecord ar = audioRecord;
        audioRecord = null;
        if (ar != null) {
            try { if (ar.getRecordingState() == AudioRecord.RECORDSTATE_RECORDING) ar.stop(); } catch (Exception ignored) {}
            try { ar.release(); } catch (Exception ignored) {}
        }
        Thread t = recordThread;
        recordThread = null;
        if (t != null && t != Thread.currentThread()) { try { t.join(600); } catch (Exception ignored) {} }
        ByteArrayOutputStream buf = recordBuf;
        recordBuf = null;
        if (!sendResult) return;
        byte[] pcm = buf == null ? new byte[0] : buf.toByteArray();
        if (pcm.length < 3200) { jsRecError("录音太短"); return; }
        jsRecDone(Base64.encodeToString(pcm, Base64.NO_WRAP), RECORD_RATE);
    }

    private void jsRecStart() { evalJs("window.onNativeRecStart && window.onNativeRecStart()"); }
    private void jsRecDone(String b64, int rate) { evalJs("window.onNativeRecDone && window.onNativeRecDone(" + JSONObject.quote(b64) + "," + rate + ")"); }
    private void jsRecError(String msg) { evalJs("window.onNativeRecError && window.onNativeRecError(" + JSONObject.quote(msg) + ")"); }

    private void startVoiceInputFromJs() {
        voiceActive = true;
        clientRetries = 0;
        fallbackTried = false;
        jsVoiceStart();
        if (!UrlPolicy.isTrustedHost(UrlPolicy.hostOf(web.getUrl()), serverHost())) {
            voiceActive = false;
            jsVoiceError("not-allowed");
            return;
        }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            pendingVoiceStart = true;
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_AUDIO);
            return;
        }
        startRecognition();
    }

    private void stopVoiceInputFromJs() {
        voiceActive = false;
        if (recognizer != null) {
            try { recognizer.stopListening(); } catch (Exception ignored) {}
        }
    }

    private void startRecognition() {
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            jsVoiceError("unavailable");
            return;
        }
        destroyRecognizer();
        try {
            recognizer = SpeechRecognizer.createSpeechRecognizer(this);
        } catch (Exception e) {
            if (!fallbackSystemRecognizer()) jsVoiceError("client:" + e.getClass().getSimpleName());
            return;
        }
        recognizer.setRecognitionListener(new RecognitionListener() {
            @Override public void onReadyForSpeech(Bundle params) {}
            @Override public void onBeginningOfSpeech() {}
            @Override public void onRmsChanged(float rmsdB) {}
            @Override public void onBufferReceived(byte[] buffer) {}
            @Override public void onEndOfSpeech() {}
            @Override public void onEvent(int eventType, Bundle params) {}

            @Override
            public void onError(int error) {
                destroyRecognizer();
                if (error == SpeechRecognizer.ERROR_CLIENT && clientRetries < 1) {
                    // createSpeechRecognizer 是异步绑定的，立刻 startListening 会报 ERROR_CLIENT，稍等再试一次
                    clientRetries++;
                    new android.os.Handler(getMainLooper()).postDelayed(() -> { if (voiceActive) startRecognition(); }, 350);
                    return;
                }
                if (error == SpeechRecognizer.ERROR_CLIENT || error == SpeechRecognizer.ERROR_SERVER || error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY) {
                    if (fallbackSystemRecognizer()) return;
                }
                voiceActive = false;
                jsVoiceError(voiceErrorCode(error) + ":" + error);
            }

            @Override
            public void onResults(Bundle results) {
                destroyRecognizer();
                if (!voiceActive) return;
                voiceActive = false;
                ArrayList<String> list = results == null ? null : results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                String text = (list != null && !list.isEmpty() && list.get(0) != null) ? list.get(0).trim() : "";
                if (text.isEmpty()) jsVoiceError("no-speech");
                else jsVoiceResult(text, true);
            }

            @Override
            public void onPartialResults(Bundle partialResults) {
                if (!voiceActive) return;
                ArrayList<String> list = partialResults == null ? null : partialResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
                if (list != null && !list.isEmpty() && list.get(0) != null && !list.get(0).trim().isEmpty()) {
                    jsVoiceResult(list.get(0).trim(), false);
                }
            }
        });
        final Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "zh-CN");
        i.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        i.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
        // 等系统识别服务绑定完成再开始，避免立刻 startListening 触发 ERROR_CLIENT
        new android.os.Handler(getMainLooper()).postDelayed(() -> {
            if (recognizer == null) return;
            try {
                recognizer.startListening(i);
            } catch (Exception e) {
                destroyRecognizer();
                if (!fallbackSystemRecognizer()) jsVoiceError("client:" + e.getClass().getSimpleName());
            }
        }, 300);
    }

    /* 系统 SpeechRecognizer 失败时，改用系统语音输入对话框兜底（结果在 onActivityResult 里取） */
    private boolean fallbackSystemRecognizer() {
        if (fallbackTried) return false;
        fallbackTried = true;
        voiceActive = true;
        jsVoiceStart();
        try {
            Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "zh-CN");
            i.putExtra(RecognizerIntent.EXTRA_PROMPT, "请说话…");
            i.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
            startActivityForResult(i, REQ_SPEECH);
            return true;
        } catch (Exception e) {
            voiceActive = false;
            jsVoiceError("unavailable");
            return false;
        }
    }

    private String voiceErrorCode(int error) {
        switch (error) {
            case SpeechRecognizer.ERROR_NO_MATCH:
            case SpeechRecognizer.ERROR_SPEECH_TIMEOUT:
                return "no-speech";
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS:
                return "not-allowed";
            case SpeechRecognizer.ERROR_NETWORK:
            case SpeechRecognizer.ERROR_NETWORK_TIMEOUT:
            case SpeechRecognizer.ERROR_SERVER:
                return "network";
            case SpeechRecognizer.ERROR_AUDIO:
                return "audio-capture";
            case SpeechRecognizer.ERROR_RECOGNIZER_BUSY:
                return "busy";
            case SpeechRecognizer.ERROR_CLIENT:
                return "client";
            case SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED:
            case SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE:
                return "language-not-supported";
            default:
                return "unknown";
        }
    }

    private void destroyRecognizer() {
        if (recognizer != null) {
            try { recognizer.destroy(); } catch (Exception ignored) {}
            recognizer = null;
        }
    }

    private void jsVoiceStart() {
        evalJs("window.onNativeVoiceStart && window.onNativeVoiceStart()");
    }

    private void jsVoiceResult(String text, boolean isFinal) {
        evalJs("window.onNativeVoiceResult && window.onNativeVoiceResult(" + JSONObject.quote(text) + "," + (isFinal ? "true" : "false") + ")");
    }

    private void jsVoiceError(String code) {
        evalJs("window.onNativeVoiceError && window.onNativeVoiceError(" + JSONObject.quote(code) + ")");
    }

    private void evalJs(String js) {
        if (web == null) return;
        try { web.evaluateJavascript(js, null); } catch (Exception ignored) {}
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_SPEECH) {
            voiceActive = false;
            if (resultCode == RESULT_OK && data != null) {
                ArrayList<String> list = data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
                String text = (list != null && !list.isEmpty() && list.get(0) != null) ? list.get(0).trim() : "";
                if (text.isEmpty()) jsVoiceError("no-speech");
                else jsVoiceResult(text, true);
            } else {
                jsVoiceError("no-speech");
            }
            return;
        }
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
        if (requestCode == REQ_AUDIO) {
            boolean granted = grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            if (pendingPermission != null) {
                if (granted) pendingPermission.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                else {
                    pendingPermission.deny();
                    Toast.makeText(this, "需要麦克风权限才能语音输入", Toast.LENGTH_SHORT).show();
                }
                pendingPermission = null;
                return;
            }
            if (pendingVoiceStart) {
                pendingVoiceStart = false;
                if (granted) startRecognition();
                else {
                    jsVoiceError("not-allowed");
                    Toast.makeText(this, "需要麦克风权限才能语音输入", Toast.LENGTH_SHORT).show();
                }
                return;
            }
            if (pendingRecordStart) {
                pendingRecordStart = false;
                if (granted) startNativeRecord();
                else jsRecError("not-allowed");
                return;
            }
        }
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (getServerUrl().isEmpty()) return;
        if (!isNetworkAvailable()) {
            loadFailed = true;
            showOffline("网络已断开，恢复后会自动重连");
        } else if (loadFailed) {
            retryCount = 0;
            offlineHint.setText("正在重连…");
            web.loadUrl(getServerUrl());
        }
    }

    @Override
    protected void onPause() {
        voiceActive = false;
        stopNativeRecord(false);
        if (recognizer != null) {
            try { recognizer.cancel(); } catch (Exception ignored) {}
            destroyRecognizer();
        }
        super.onPause();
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
        if (networkCallback != null) {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
            if (cm != null) { try { cm.unregisterNetworkCallback(networkCallback); } catch (Exception ignored) {} }
            networkCallback = null;
        }
        destroyRecognizer();
        stopNativeRecord(false);
        if (web != null) {
            web.loadUrl("about:blank");
            web.destroy();
        }
        super.onDestroy();
    }
}
