package com.chatone.app;

import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.OpenableColumns;
import android.provider.Settings;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import androidx.core.content.pm.PackageInfoCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import okhttp3.Call;
import okhttp3.Headers;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;

@CapacitorPlugin(name = "ChatOneNative")
public class ChatOneNativePlugin extends Plugin {

    private static final int MAX_PICK_FILE_BYTES = 25 * 1024 * 1024;
    private static final int MAX_PICK_TOTAL_BYTES = 30 * 1024 * 1024;
    private static final int MAX_PICK_FILES_COUNT = 10;
    private static final int MAX_REQUEST_RESPONSE_BYTES = 15 * 1024 * 1024;
    private static final long MAX_APK_DOWNLOAD_BYTES = 300L * 1024 * 1024;
    private static final int MAX_REDIRECTS = 5;
    private static final int MAX_ERROR_BODY_CHARS = 8192;
    private static final int MAX_MIRROR_HOSTS = 10;

    private static final Set<String> ALLOWED_APK_HOSTS = new HashSet<>(Arrays.asList(
        "github.com",
        "objects.githubusercontent.com",
        "release-assets.githubusercontent.com"
    ));

    private static final Set<String> SENSITIVE_REDIRECT_HEADERS = new HashSet<>(Arrays.asList(
        "authorization",
        "proxy-authorization",
        "x-api-key",
        "api-key",
        "x-goog-api-key",
        "cookie",
        "cookie2"
    ));

    private static final class DownloadTask {
        final String downloadId;
        final File tmpFile;
        final AtomicBoolean cancelled = new AtomicBoolean(false);
        final AtomicReference<Call> callRef = new AtomicReference<>(null);

        DownloadTask(String downloadId, File tmpFile) {
            this.downloadId = downloadId;
            this.tmpFile = tmpFile;
        }

        void cancel() {
            cancelled.set(true);
            Call c = callRef.getAndSet(null);
            if (c != null) {
                try {
                    c.cancel();
                } catch (Exception ignored) {}
            }
        }
    }

    private final ExecutorService executor = new ThreadPoolExecutor(
        2,
        12,
        60L,
        TimeUnit.SECONDS,
        new LinkedBlockingQueue<>(64),
        new ThreadPoolExecutor.AbortPolicy()
    );
    private final Set<Call> activeRequests = ConcurrentHashMap.newKeySet();
    private final Map<String, Call> activeStreams = new ConcurrentHashMap<>();
    private final Map<String, Boolean> abortedStreams = new ConcurrentHashMap<>();
    private final AtomicReference<DownloadTask> activeApkTaskRef = new AtomicReference<>(null);
    private final AtomicBoolean destroyed = new AtomicBoolean(false);
    private volatile String lastVerifiedApkPath = null;

    private final OkHttpClient baseClient = new OkHttpClient.Builder()
        .connectTimeout(25, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .followRedirects(false)
        .followSslRedirects(false)
        .build();

    @Override
    public void load() {
        super.load();
        cleanupUpdatesDirOnStartup();
    }

    @Override
    protected void handleOnDestroy() {
        destroyed.set(true);
        for (Call call : activeRequests) {
            try {
                call.cancel();
            } catch (Exception ignored) {}
        }
        activeRequests.clear();
        for (Call call : activeStreams.values()) {
            try {
                call.cancel();
            } catch (Exception ignored) {}
        }
        activeStreams.clear();
        abortedStreams.clear();
        DownloadTask task = activeApkTaskRef.getAndSet(null);
        if (task != null) {
            task.cancel();
        }
        executor.shutdownNow();
        super.handleOnDestroy();
    }

    private OkHttpClient clientWithTimeout(int timeoutMs) {
        int clamped = Math.max(5000, Math.min(300000, timeoutMs));
        return baseClient.newBuilder()
            .connectTimeout(Math.min(clamped, 30000), TimeUnit.MILLISECONDS)
            .readTimeout(clamped, TimeUnit.MILLISECONDS)
            .writeTimeout(clamped, TimeUnit.MILLISECONDS)
            .followRedirects(false)
            .followSslRedirects(false)
            .build();
    }

    private Headers buildHeaders(JSObject headersObj) {
        Headers.Builder builder = new Headers.Builder();
        if (headersObj == null) return builder.build();
        Iterator<String> keys = headersObj.keys();
        while (keys.hasNext()) {
            String key = keys.next();
            if (key == null || key.trim().isEmpty()) continue;
            String value = headersObj.optString(key, null);
            if (value != null) {
                builder.addUnsafeNonAscii(key.trim(), value);
            }
        }
        return builder.build();
    }

    private JSObject headersToJSObject(Headers headers) {
        JSObject obj = new JSObject();
        for (int i = 0; i < headers.size(); i++) {
            String name = headers.name(i);
            if (name != null) {
                obj.put(name.toLowerCase(Locale.ROOT), headers.value(i));
            }
        }
        return obj;
    }

    private boolean isMethodWithoutBody(String method) {
        return "GET".equalsIgnoreCase(method) || "HEAD".equalsIgnoreCase(method);
    }

    private RequestBody buildRequestBody(String method, String bodyText, String bodyBase64, Headers headers) {
        if (isMethodWithoutBody(method)) {
            return null;
        }
        String ct = headers.get("Content-Type");
        if (ct == null) ct = headers.get("content-type");
        if (bodyBase64 != null && !bodyBase64.isEmpty()) {
            byte[] bytes = Base64.decode(bodyBase64, Base64.DEFAULT);
            MediaType mt = MediaType.parse(ct != null ? ct : "application/octet-stream");
            return RequestBody.create(bytes, mt);
        }
        if (bodyText != null) {
            MediaType mt = MediaType.parse(ct != null ? ct : "application/json; charset=utf-8");
            return RequestBody.create(bodyText.getBytes(StandardCharsets.UTF_8), mt);
        }
        // OkHttp requires a non-null empty RequestBody for POST/PUT/PATCH and allows null for MKCOL/PROPFIND/DELETE
        if ("POST".equalsIgnoreCase(method) || "PUT".equalsIgnoreCase(method) || "PATCH".equalsIgnoreCase(method)) {
            return RequestBody.create(new byte[0], ct != null ? MediaType.parse(ct) : null);
        }
        return null;
    }

    private boolean isRedirectStatus(int code) {
        return code == 301 || code == 302 || code == 303 || code == 307 || code == 308;
    }

    private boolean isSameOrigin(HttpUrl a, HttpUrl b) {
        return a.scheme().equalsIgnoreCase(b.scheme())
            && a.host().equalsIgnoreCase(b.host())
            && a.port() == b.port();
    }

    private Headers stripHeadersForRedirect(Headers original, boolean stripSensitive, boolean stripBodyHeaders) {
        Headers.Builder b = new Headers.Builder();
        for (int i = 0; i < original.size(); i++) {
            String name = original.name(i);
            String lower = name.toLowerCase(Locale.ROOT);
            if ("host".equals(lower)) continue;
            if (stripSensitive && SENSITIVE_REDIRECT_HEADERS.contains(lower)) continue;
            if (stripBodyHeaders && ("content-length".equals(lower) || "content-type".equals(lower)
                || "content-encoding".equals(lower) || "transfer-encoding".equals(lower))) {
                continue;
            }
            b.addUnsafeNonAscii(name, original.value(i));
        }
        return b.build();
    }

    private static boolean isDisallowedMirrorHost(String rawHost) {
        if (rawHost == null) return true;
        String host = rawHost.trim().toLowerCase(Locale.ROOT);
        if (host.startsWith("[") && host.endsWith("]")) {
            host = host.substring(1, host.length() - 1);
        }
        if (host.isEmpty() || host.contains(" ") || host.contains("/") || host.contains("@") || host.contains("\\")) {
            return true;
        }
        if ("localhost".equals(host)
            || "::1".equals(host)
            || "::".equals(host)
            || "0.0.0.0".equals(host)
            || host.startsWith("127.")
            || host.startsWith("10.")
            || host.startsWith("192.168.")
            || host.startsWith("169.254.")
            || ((host.startsWith("fc") || host.startsWith("fd")) && host.contains(":"))
            || host.startsWith("fe80:")
            || host.matches("^172\\.(1[6-9]|2\\d|3[0-1])\\..*")) {
            return true;
        }
        java.util.regex.Matcher mappedHex = java.util.regex.Pattern
            .compile("^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$")
            .matcher(host);
        if (mappedHex.matches()) {
            int hi = Integer.parseInt(mappedHex.group(1), 16);
            int lo = Integer.parseInt(mappedHex.group(2), 16);
            String ipv4 = ((hi >> 8) & 0xff) + "." + (hi & 0xff) + "." + ((lo >> 8) & 0xff) + "." + (lo & 0xff);
            return isDisallowedMirrorHost(ipv4);
        }
        if (host.startsWith("::ffff:")) {
            return isDisallowedMirrorHost(host.substring("::ffff:".length()));
        }
        return false;
    }

    private Set<String> parseAllowedMirrorHosts(JSArray arr) {
        Set<String> out = new HashSet<>();
        if (arr == null || arr.length() == 0) return out;
        for (int i = 0; i < arr.length() && out.size() < MAX_MIRROR_HOSTS; i++) {
            try {
                String raw = arr.getString(i);
                if (raw == null) continue;
                String candidate = raw.trim().toLowerCase(Locale.ROOT);
                if (candidate.isEmpty()) continue;
                HttpUrl parsed = candidate.startsWith("https://")
                    ? HttpUrl.parse(candidate)
                    : HttpUrl.parse("https://" + candidate);
                if (parsed == null || !"https".equalsIgnoreCase(parsed.scheme())) continue;
                if (!parsed.username().isEmpty() || !parsed.password().isEmpty()) continue;
                String host = parsed.host().toLowerCase(Locale.ROOT);
                if (!isDisallowedMirrorHost(host) && !ALLOWED_APK_HOSTS.contains(host)) {
                    out.add(host);
                }
            } catch (Exception ignored) {}
        }
        return out;
    }

    private HttpUrl validateApkUrl(String rawUrl, Set<String> extraAllowedHosts) {
        if (rawUrl == null || rawUrl.trim().isEmpty()) {
            throw new IllegalArgumentException("APK 下载地址为空");
        }
        HttpUrl parsed = HttpUrl.parse(rawUrl.trim());
        if (parsed == null) {
            throw new IllegalArgumentException("无效的 APK 下载地址");
        }
        if (!"https".equalsIgnoreCase(parsed.scheme())) {
            throw new SecurityException("仅允许通过 HTTPS 下载 APK 更新包");
        }
        if (!parsed.username().isEmpty() || !parsed.password().isEmpty()) {
            throw new SecurityException("APK 下载地址不允许包含认证信息");
        }
        String host = parsed.host().toLowerCase(Locale.ROOT);
        boolean allowed = ALLOWED_APK_HOSTS.contains(host)
            || (extraAllowedHosts != null && extraAllowedHosts.contains(host));
        if (!allowed) {
            throw new SecurityException("拒绝从非白名单域名下载 APK: " + host);
        }
        return parsed;
    }

    private String normalizeSha256(String raw) {
        if (raw == null) return null;
        String trimmed = raw.trim().toLowerCase(Locale.ROOT);
        if (trimmed.isEmpty()) return null;
        if (trimmed.length() != 64 || !trimmed.matches("[0-9a-f]{64}")) {
            throw new IllegalArgumentException("无效的 expectedSha256 校验值格式");
        }
        return trimmed;
    }

    private byte[] readResponseBytesBounded(ResponseBody body, int maxBytes) throws Exception {
        if (body == null) return new byte[0];
        long declaredLen = body.contentLength();
        if (declaredLen > maxBytes) {
            throw new IllegalStateException("响应体超过 " + (maxBytes / (1024 * 1024)) + "MB 上限");
        }
        try (InputStream is = body.byteStream();
             ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
            byte[] buf = new byte[16384];
            int total = 0;
            int n;
            while ((n = is.read(buf)) != -1) {
                if (total + n > maxBytes) {
                    throw new IllegalStateException("响应体超过 " + (maxBytes / (1024 * 1024)) + "MB 上限");
                }
                bos.write(buf, 0, n);
                total += n;
            }
            return bos.toByteArray();
        }
    }

    private Response executeWithSafeRedirects(
        OkHttpClient client,
        Request initialReq,
        String streamRequestId,
        Set<Call> trackedRequests,
        AtomicReference<Call> finalCallHolder
    ) throws Exception {
        Request currentReq = initialReq;
        for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
            if (destroyed.get()) {
                throw new InterruptedException("Plugin destroyed");
            }
            if (streamRequestId != null && Boolean.TRUE.equals(abortedStreams.get(streamRequestId))) {
                throw new InterruptedException("Aborted");
            }

            Call okCall = client.newCall(currentReq);
            if (trackedRequests != null) {
                trackedRequests.add(okCall);
            }
            if (streamRequestId != null) {
                activeStreams.put(streamRequestId, okCall);
                if (Boolean.TRUE.equals(abortedStreams.get(streamRequestId))) {
                    activeStreams.remove(streamRequestId, okCall);
                    if (trackedRequests != null) trackedRequests.remove(okCall);
                    okCall.cancel();
                    throw new InterruptedException("Aborted");
                }
            }

            Response resp;
            try {
                resp = okCall.execute();
            } catch (Exception ex) {
                if (trackedRequests != null) {
                    trackedRequests.remove(okCall);
                }
                if (streamRequestId != null) {
                    activeStreams.remove(streamRequestId, okCall);
                }
                throw ex;
            }

            if (!isRedirectStatus(resp.code())) {
                if (finalCallHolder != null) {
                    finalCallHolder.set(okCall);
                }
                return resp;
            }

            String location = resp.header("Location");
            if (location == null || location.trim().isEmpty()) {
                if (finalCallHolder != null) {
                    finalCallHolder.set(okCall);
                }
                return resp;
            }
            if (trackedRequests != null) {
                trackedRequests.remove(okCall);
            }
            if (hop == MAX_REDIRECTS) {
                resp.close();
                throw new IllegalStateException("重定向次数过多（超过 " + MAX_REDIRECTS + " 次）");
            }

            HttpUrl nextUrl = currentReq.url().resolve(location.trim());
            if (nextUrl == null || (!"http".equalsIgnoreCase(nextUrl.scheme()) && !"https".equalsIgnoreCase(nextUrl.scheme()))) {
                resp.close();
                throw new SecurityException("重定向目标协议不受支持");
            }

            int code = resp.code();
            resp.close();

            boolean downgrade = "https".equalsIgnoreCase(currentReq.url().scheme())
                && "http".equalsIgnoreCase(nextUrl.scheme());
            boolean crossOrigin = !isSameOrigin(currentReq.url(), nextUrl);
            boolean stripSensitive = downgrade || crossOrigin;

            String method = currentReq.method();
            RequestBody nextBody = currentReq.body();
            boolean stripBodyHeaders = false;
            if (code == 303 && !"GET".equalsIgnoreCase(method) && !"HEAD".equalsIgnoreCase(method)) {
                method = "GET";
                nextBody = null;
                stripBodyHeaders = true;
            } else if ((code == 301 || code == 302) && "POST".equalsIgnoreCase(method)) {
                method = "GET";
                nextBody = null;
                stripBodyHeaders = true;
            }

            Headers nextHeaders = stripHeadersForRedirect(currentReq.headers(), stripSensitive, stripBodyHeaders);
            currentReq = new Request.Builder()
                .url(nextUrl)
                .headers(nextHeaders)
                .method(method, nextBody)
                .build();
        }
        throw new IllegalStateException("重定向失败");
    }

    @PluginMethod
    public void request(final PluginCall call) {
        final String url = call.getString("url");
        if (url == null || url.trim().isEmpty()) {
            call.reject("URL is required");
            return;
        }
        final String method = call.getString("method", "GET").toUpperCase(Locale.ROOT);
        final JSObject headersObj = call.getObject("headers");
        final String bodyText = call.getString("body");
        final String bodyBase64 = call.getString("bodyBase64");
        final String responseType = call.getString("responseType", "text");
        final int timeoutMs = call.getInt("timeoutMs", 30000);

        try {
            executor.submit(() -> {
                try {
                    Headers headers = buildHeaders(headersObj);
                    RequestBody reqBody = buildRequestBody(method, bodyText, bodyBase64, headers);
                    Request req = new Request.Builder()
                        .url(url.trim())
                        .headers(headers)
                        .method(method, reqBody)
                        .build();

                    OkHttpClient client = clientWithTimeout(timeoutMs);
                    AtomicReference<Call> finalCallRef = new AtomicReference<>(null);
                    try (Response resp = executeWithSafeRedirects(client, req, null, activeRequests, finalCallRef)) {
                        JSObject result = new JSObject();
                        int code = resp.code();
                        result.put("status", code);
                        result.put("ok", code >= 200 && code < 300);
                        result.put("headers", headersToJSObject(resp.headers()));

                        ResponseBody respBody = resp.body();
                        byte[] bytes = readResponseBytesBounded(respBody, MAX_REQUEST_RESPONSE_BYTES);
                        if ("base64".equalsIgnoreCase(responseType)) {
                            result.put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP));
                            result.put("text", "");
                        } else {
                            MediaType mt = respBody != null ? respBody.contentType() : null;
                            Charset cs = mt != null && mt.charset(StandardCharsets.UTF_8) != null
                                ? mt.charset(StandardCharsets.UTF_8)
                                : StandardCharsets.UTF_8;
                            result.put("text", new String(bytes, cs));
                        }
                        call.resolve(result);
                    } finally {
                        Call finishedCall = finalCallRef.getAndSet(null);
                        if (finishedCall != null) {
                            activeRequests.remove(finishedCall);
                        }
                    }
                } catch (Exception ex) {
                    call.reject(ex.getMessage() != null ? ex.getMessage() : ex.getClass().getSimpleName(), ex);
                }
            });
        } catch (RejectedExecutionException ex) {
            call.reject("请求队列已满，请稍后重试", ex);
        }
    }

    @PluginMethod
    public void startStream(final PluginCall call) {
        final String requestId = call.getString("requestId");
        final String url = call.getString("url");
        if (requestId == null || requestId.isEmpty() || url == null || url.trim().isEmpty()) {
            call.reject("requestId and url are required");
            return;
        }
        final String method = call.getString("method", "POST").toUpperCase(Locale.ROOT);
        final JSObject headersObj = call.getObject("headers");
        final String bodyText = call.getString("body");
        final int timeoutMs = call.getInt("timeoutMs", 180000);

        abortedStreams.remove(requestId);

        try {
            Headers headers = buildHeaders(headersObj);
            RequestBody reqBody = buildRequestBody(method, bodyText, null, headers);
            Request req = new Request.Builder()
                .url(url.trim())
                .headers(headers)
                .method(method, reqBody)
                .build();
            OkHttpClient client = clientWithTimeout(timeoutMs);

            executor.submit(() -> runStreamCall(requestId, client, req));

            JSObject ack = new JSObject();
            ack.put("started", true);
            call.resolve(ack);
        } catch (RejectedExecutionException ex) {
            activeStreams.remove(requestId);
            call.reject("并发流数量已达上限，请稍后重试", ex);
        } catch (Exception ex) {
            activeStreams.remove(requestId);
            call.reject(ex.getMessage() != null ? ex.getMessage() : "Failed to start stream", ex);
        }
    }

    private void runStreamCall(String requestId, OkHttpClient client, Request initialReq) {
        try (Response resp = executeWithSafeRedirects(client, initialReq, requestId, null, null)) {
            JSObject respEv = new JSObject();
            respEv.put("requestId", requestId);
            respEv.put("type", "response");
            respEv.put("status", resp.code());
            respEv.put("headers", headersToJSObject(resp.headers()));
            notifyListeners("streamEvent", respEv);

            ResponseBody body = resp.body();
            if (body != null) {
                try (InputStream is = body.byteStream();
                     InputStreamReader reader = new InputStreamReader(is, StandardCharsets.UTF_8)) {
                    char[] buf = new char[2048];
                    int readCount;
                    int totalErrorChars = 0;
                    boolean isErrorStatus = !resp.isSuccessful();
                    while ((readCount = reader.read(buf)) != -1) {
                        if (Boolean.TRUE.equals(abortedStreams.get(requestId))) {
                            break;
                        }
                        if (readCount > 0) {
                            if (isErrorStatus) {
                                int allow = Math.min(readCount, Math.max(0, MAX_ERROR_BODY_CHARS - totalErrorChars));
                                if (allow <= 0) break;
                                totalErrorChars += allow;
                                JSObject chunkEv = new JSObject();
                                chunkEv.put("requestId", requestId);
                                chunkEv.put("type", "chunk");
                                chunkEv.put("data", new String(buf, 0, allow));
                                notifyListeners("streamEvent", chunkEv);
                            } else {
                                JSObject chunkEv = new JSObject();
                                chunkEv.put("requestId", requestId);
                                chunkEv.put("type", "chunk");
                                chunkEv.put("data", new String(buf, 0, readCount));
                                notifyListeners("streamEvent", chunkEv);
                            }
                        }
                    }
                }
            }

            Call currentCall = activeStreams.get(requestId);
            JSObject endEv = new JSObject();
            endEv.put("requestId", requestId);
            endEv.put("type", "end");
            endEv.put("aborted", Boolean.TRUE.equals(abortedStreams.get(requestId)) || (currentCall != null && currentCall.isCanceled()));
            notifyListeners("streamEvent", endEv);
        } catch (Exception ex) {
            Call currentCall = activeStreams.get(requestId);
            boolean aborted = Boolean.TRUE.equals(abortedStreams.get(requestId))
                || (currentCall != null && currentCall.isCanceled())
                || (ex instanceof InterruptedException && Boolean.TRUE.equals(abortedStreams.get(requestId)));
            JSObject errEv = new JSObject();
            errEv.put("requestId", requestId);
            errEv.put("type", "error");
            errEv.put("aborted", aborted);
            errEv.put("error", aborted ? "Aborted" : (ex.getMessage() != null ? ex.getMessage() : ex.getClass().getSimpleName()));
            notifyListeners("streamEvent", errEv);
        } finally {
            activeStreams.remove(requestId);
            abortedStreams.remove(requestId);
        }
    }

    @PluginMethod
    public void abortStream(final PluginCall call) {
        String requestId = call.getString("requestId");
        if (requestId != null) {
            abortedStreams.put(requestId, true);
            Call okCall = activeStreams.remove(requestId);
            if (okCall != null) {
                okCall.cancel();
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void openExternal(final PluginCall call) {
        String rawUrl = call.getString("url");
        if (rawUrl == null || rawUrl.trim().isEmpty()) {
            call.reject("URL is required");
            return;
        }
        try {
            Uri uri = Uri.parse(rawUrl.trim());
            String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase(Locale.ROOT) : "";
            if (!"http".equals(scheme) && !"https".equals(scheme) && !"mailto".equals(scheme)) {
                call.reject("Unsupported URL scheme");
                return;
            }
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception ex) {
            call.reject(ex.getMessage() != null ? ex.getMessage() : "Unable to open URL", ex);
        }
    }

    @PluginMethod
    public void pickFiles(final PluginCall call) {
        boolean multiple = Boolean.TRUE.equals(call.getBoolean("multiple", false));
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        if (multiple) {
            intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        }
        JSArray mimeTypesArr = call.getArray("mimeTypes");
        if (mimeTypesArr != null && mimeTypesArr.length() > 0) {
            try {
                String[] mimes = new String[mimeTypesArr.length()];
                for (int i = 0; i < mimeTypesArr.length(); i++) {
                    mimes[i] = mimeTypesArr.getString(i);
                }
                intent.putExtra(Intent.EXTRA_MIME_TYPES, mimes);
            } catch (Exception ignored) {}
        }
        startActivityForResult(call, intent, "handlePickFilesResult");
    }

    @ActivityCallback
    private void handlePickFilesResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            JSObject out = new JSObject();
            out.put("files", new JSArray());
            call.resolve(out);
            return;
        }
        final Intent data = result.getData();
        try {
            executor.submit(() -> {
                try {
                    JSArray files = new JSArray();
                    long totalBytes = 0;
                    ClipData clip = data.getClipData();
                    if (clip != null && clip.getItemCount() > 0) {
                        int count = clip.getItemCount();
                        if (count > MAX_PICK_FILES_COUNT) {
                            throw new IllegalStateException("一次最多选择 " + MAX_PICK_FILES_COUNT + " 个文件");
                        }
                        for (int i = 0; i < count; i++) {
                            Uri uri = clip.getItemAt(i).getUri();
                            if (uri != null) {
                                JSObject fileObj = readUriToJSObject(uri, MAX_PICK_TOTAL_BYTES - totalBytes);
                                if (fileObj != null) {
                                    totalBytes += fileObj.optInt("size", 0);
                                    files.put(fileObj);
                                }
                            }
                        }
                    } else if (data.getData() != null) {
                        JSObject fileObj = readUriToJSObject(data.getData(), MAX_PICK_TOTAL_BYTES);
                        if (fileObj != null) files.put(fileObj);
                    }
                    JSObject out = new JSObject();
                    out.put("files", files);
                    call.resolve(out);
                } catch (Exception ex) {
                    call.reject(ex.getMessage() != null ? ex.getMessage() : "读取所选文件失败", ex);
                }
            });
        } catch (RejectedExecutionException ex) {
            call.reject("任务队列已满，请稍后重试", ex);
        }
    }

    private JSObject readUriToJSObject(Uri uri, long remainingTotalBytes) throws Exception {
        ContentResolver resolver = getContext().getContentResolver();
        String name = "file";
        long size = -1;
        try (Cursor cursor = resolver.query(uri, new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE }, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (nameIdx >= 0 && !cursor.isNull(nameIdx)) {
                    name = cursor.getString(nameIdx);
                }
                int sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE);
                if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                    size = cursor.getLong(sizeIdx);
                }
            }
        }
        if (size > MAX_PICK_FILE_BYTES) {
            throw new IllegalStateException("文件 \"" + name + "\" 超过 25MB 限制");
        }
        if (size > remainingTotalBytes) {
            throw new IllegalStateException("所选文件总大小超过 30MB 限制");
        }
        String mimeType = resolver.getType(uri);
        if (mimeType == null || mimeType.trim().isEmpty()) {
            mimeType = "application/octet-stream";
        }
        byte[] bytes;
        try (InputStream is = resolver.openInputStream(uri);
             ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
            if (is == null) return null;
            byte[] buf = new byte[16384];
            long total = 0;
            int n;
            while ((n = is.read(buf)) != -1) {
                total += n;
                if (total > MAX_PICK_FILE_BYTES) {
                    throw new IllegalStateException("文件 \"" + name + "\" 超过 25MB 限制");
                }
                if (total > remainingTotalBytes) {
                    throw new IllegalStateException("所选文件总大小超过 30MB 限制");
                }
                bos.write(buf, 0, n);
            }
            bytes = bos.toByteArray();
        }
        JSObject item = new JSObject();
        item.put("name", name);
        item.put("mimeType", mimeType);
        item.put("size", bytes.length);
        item.put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP));
        return item;
    }

    @PluginMethod
    public void getAppInfo(final PluginCall call) {
        try {
            PackageManager pm = getContext().getPackageManager();
            String pkgName = getContext().getPackageName();
            PackageInfo pInfo = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                ? pm.getPackageInfo(pkgName, PackageManager.PackageInfoFlags.of(0))
                : pm.getPackageInfo(pkgName, 0);
            JSObject obj = new JSObject();
            obj.put("packageName", pkgName);
            obj.put("versionName", pInfo.versionName != null ? pInfo.versionName : "1.0.0");
            obj.put("versionCode", PackageInfoCompat.getLongVersionCode(pInfo));
            obj.put("abi", Build.SUPPORTED_ABIS != null && Build.SUPPORTED_ABIS.length > 0 ? Build.SUPPORTED_ABIS[0] : "arm64-v8a");
            call.resolve(obj);
        } catch (Exception ex) {
            call.reject("Unable to read package info", ex);
        }
    }

    @PluginMethod
    public void canRequestPackageInstalls(final PluginCall call) {
        boolean allowed = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            allowed = getContext().getPackageManager().canRequestPackageInstalls();
        }
        JSObject obj = new JSObject();
        obj.put("allowed", allowed);
        call.resolve(obj);
    }

    @PluginMethod
    public void openInstallPermissionSettings(final PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                Intent intent = new Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getContext().getPackageName())
                );
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
            } catch (Exception ex) {
                call.reject(ex.getMessage() != null ? ex.getMessage() : "无法打开安装权限设置", ex);
                return;
            }
        }
        call.resolve();
    }

    private File getUpdatesDir() {
        File updatesDir = new File(getContext().getCacheDir(), "updates");
        if (!updatesDir.exists()) {
            updatesDir.mkdirs();
        }
        return updatesDir;
    }

    private void cleanupUpdatesDir(File keepFile) {
        try {
            File updatesDir = new File(getContext().getCacheDir(), "updates");
            if (!updatesDir.exists() || !updatesDir.isDirectory()) return;
            String keepCanonical = keepFile != null ? keepFile.getCanonicalPath() : null;
            File[] children = updatesDir.listFiles();
            if (children == null) return;
            for (File f : children) {
                if (!f.isFile()) continue;
                String name = f.getName().toLowerCase(Locale.ROOT);
                if (name.endsWith(".apk") || name.endsWith(".download")) {
                    if (keepCanonical == null || !f.getCanonicalPath().equals(keepCanonical)) {
                        //noinspection ResultOfMethodCallIgnored
                        f.delete();
                    }
                }
            }
        } catch (Exception ignored) {}
    }

    private void cleanupUpdatesDirOnStartup() {
        try {
            File updatesDir = new File(getContext().getCacheDir(), "updates");
            if (!updatesDir.exists() || !updatesDir.isDirectory()) return;
            PackageManager pm = getContext().getPackageManager();
            String pkgName = getContext().getPackageName();
            PackageInfo installedInfo = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
                ? pm.getPackageInfo(pkgName, PackageManager.PackageInfoFlags.of(0))
                : pm.getPackageInfo(pkgName, 0);
            long installedVersionCode = PackageInfoCompat.getLongVersionCode(installedInfo);

            File[] children = updatesDir.listFiles();
            if (children == null) return;
            File newestKeepApk = null;
            long newestModified = -1L;

            for (File f : children) {
                if (!f.isFile()) continue;
                String name = f.getName().toLowerCase(Locale.ROOT);
                if (name.endsWith(".download")) {
                    //noinspection ResultOfMethodCallIgnored
                    f.delete();
                } else if (name.endsWith(".apk")) {
                    PackageInfo archiveInfo = getArchivePackageInfo(f.getAbsolutePath(), 0);
                    if (archiveInfo == null
                        || !pkgName.equals(archiveInfo.packageName)
                        || PackageInfoCompat.getLongVersionCode(archiveInfo) <= installedVersionCode) {
                        //noinspection ResultOfMethodCallIgnored
                        f.delete();
                    } else if (f.lastModified() >= newestModified) {
                        newestModified = f.lastModified();
                        newestKeepApk = f;
                    }
                }
            }
            if (newestKeepApk != null) {
                cleanupUpdatesDir(newestKeepApk);
            }
        } catch (Exception ignored) {}
    }

    private static String bytesToHex(byte[] bytes) {
        char[] hex = "0123456789abcdef".toCharArray();
        char[] out = new char[bytes.length * 2];
        for (int i = 0; i < bytes.length; i++) {
            int v = bytes[i] & 0xFF;
            out[i * 2] = hex[v >>> 4];
            out[i * 2 + 1] = hex[v & 0x0F];
        }
        return new String(out);
    }

    private PackageInfo getArchivePackageInfo(String apkPath, int legacyFlags) {
        PackageManager pm = getContext().getPackageManager();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return pm.getPackageArchiveInfo(apkPath, PackageManager.PackageInfoFlags.of(legacyFlags));
        }
        //noinspection deprecation
        return pm.getPackageArchiveInfo(apkPath, legacyFlags);
    }

    private Set<String> extractCertDigests(PackageInfo info) throws Exception {
        Set<String> digests = new HashSet<>();
        if (info == null) return digests;
        Signature[] sigs = null;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P && info.signingInfo != null) {
            sigs = info.signingInfo.hasMultipleSigners()
                ? info.signingInfo.getApkContentsSigners()
                : info.signingInfo.getSigningCertificateHistory();
        } else {
            //noinspection deprecation
            sigs = info.signatures;
        }
        if (sigs == null) return digests;
        for (Signature sig : sigs) {
            if (sig == null) continue;
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            digests.add(bytesToHex(md.digest(sig.toByteArray())));
        }
        return digests;
    }

    private String computeFileSha256(File file) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        try (InputStream is = new FileInputStream(file)) {
            byte[] buf = new byte[32768];
            int n;
            while ((n = is.read(buf)) != -1) {
                md.update(buf, 0, n);
            }
        }
        return bytesToHex(md.digest());
    }

    private void verifyApkFile(File apkFile, String expectedSha256) throws Exception {
        if (expectedSha256 != null && !expectedSha256.isEmpty()) {
            String actualSha = computeFileSha256(apkFile);
            if (!actualSha.equalsIgnoreCase(expectedSha256)) {
                throw new SecurityException("APK SHA-256 校验失败，文件可能已损坏或被篡改");
            }
        }

        PackageManager pm = getContext().getPackageManager();
        String pkgName = getContext().getPackageName();
        int sigFlag = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
            ? PackageManager.GET_SIGNING_CERTIFICATES
            : PackageManager.GET_SIGNATURES;

        PackageInfo installedInfo = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            ? pm.getPackageInfo(pkgName, PackageManager.PackageInfoFlags.of(sigFlag))
            : pm.getPackageInfo(pkgName, sigFlag);
        PackageInfo archiveInfo = getArchivePackageInfo(apkFile.getAbsolutePath(), sigFlag);

        if (archiveInfo == null || archiveInfo.packageName == null) {
            throw new SecurityException("无法解析 APK 安装包元数据");
        }
        if (!pkgName.equals(archiveInfo.packageName)) {
            throw new SecurityException("APK 包名与当前应用不一致，已拒绝安装");
        }

        Set<String> installedDigests = extractCertDigests(installedInfo);
        Set<String> archiveDigests = extractCertDigests(archiveInfo);
        if (installedDigests.isEmpty() || archiveDigests.isEmpty()) {
            throw new SecurityException("无法读取 APK 签名证书，已拒绝安装");
        }
        if (!installedDigests.equals(archiveDigests)) {
            throw new SecurityException("APK 签名证书与当前已安装应用不一致，已拒绝安装");
        }
    }

    private boolean isStrictlyInsideUpdatesDir(File target) {
        try {
            File updatesDir = new File(getContext().getCacheDir(), "updates");
            String baseCanonical = updatesDir.getCanonicalPath() + File.separator;
            String targetCanonical = target.getCanonicalPath();
            return targetCanonical.startsWith(baseCanonical);
        } catch (Exception ex) {
            return false;
        }
    }

    @PluginMethod
    public void downloadApk(final PluginCall call) {
        final HttpUrl initialUrl;
        final String expectedSha256;
        final Set<String> allowedMirrorHosts = parseAllowedMirrorHosts(call.getArray("allowedMirrorHosts"));
        try {
            initialUrl = validateApkUrl(call.getString("url"), allowedMirrorHosts);
            expectedSha256 = normalizeSha256(call.getString("expectedSha256"));
        } catch (Exception ex) {
            call.reject(ex.getMessage() != null ? ex.getMessage() : "APK 下载参数无效", ex);
            return;
        }

        String rawDownloadId = call.getString("downloadId");
        final String downloadId = (rawDownloadId != null && !rawDownloadId.trim().isEmpty())
            ? rawDownloadId.trim().replaceAll("[^a-zA-Z0-9._-]", "_")
            : UUID.randomUUID().toString();

        String rawName = call.getString("fileName", "ChatOne-update.apk");
        String sanitized = rawName.replaceAll("[^a-zA-Z0-9._-]", "_");
        if (sanitized.isEmpty() || ".".equals(sanitized) || "..".equals(sanitized)) {
            sanitized = "ChatOne-update.apk";
        }
        final String finalFileName = sanitized.endsWith(".apk") ? sanitized : sanitized + ".apk";

        final File updatesDir = getUpdatesDir();
        final File finalFile = new File(updatesDir, finalFileName);
        final File tmpFile = new File(updatesDir, finalFileName + "." + downloadId + ".download");

        final DownloadTask task = new DownloadTask(downloadId, tmpFile);
        final DownloadTask previous = activeApkTaskRef.getAndSet(task);
        if (previous != null) {
            previous.cancel();
        }

        try {
            executor.submit(() -> {
                if (tmpFile.exists()) {
                    //noinspection ResultOfMethodCallIgnored
                    tmpFile.delete();
                }

                emitApkProgress(downloadId, "downloading", 0, null, null, null);

                Response resp = null;
                try {
                    OkHttpClient dlClient = baseClient.newBuilder()
                        .connectTimeout(30, TimeUnit.SECONDS)
                        .readTimeout(120, TimeUnit.SECONDS)
                        .followRedirects(false)
                        .followSslRedirects(false)
                        .build();

                    HttpUrl currentUrl = initialUrl;
                    for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
                        if (task.cancelled.get() || destroyed.get()) {
                            throw new InterruptedException("Download cancelled");
                        }
                        validateApkUrl(currentUrl.toString(), allowedMirrorHosts);
                        Request req = new Request.Builder()
                            .url(currentUrl)
                            .header("User-Agent", "ChatOne-Android")
                            .get()
                            .build();
                        Call dlCall = dlClient.newCall(req);
                        task.callRef.set(dlCall);
                        if (task.cancelled.get()) {
                            dlCall.cancel();
                            throw new InterruptedException("Download cancelled");
                        }
                        Response candidate = dlCall.execute();
                        if (!isRedirectStatus(candidate.code())) {
                            resp = candidate;
                            break;
                        }
                        String location = candidate.header("Location");
                        candidate.close();
                        if (location == null || location.trim().isEmpty()) {
                            throw new IllegalStateException("APK 重定向响应缺少 Location 头");
                        }
                        if (hop == MAX_REDIRECTS) {
                            throw new IllegalStateException("APK 下载重定向次数过多");
                        }
                        HttpUrl resolved = currentUrl.resolve(location.trim());
                        if (resolved == null) {
                            throw new SecurityException("无效的重定向地址");
                        }
                        currentUrl = validateApkUrl(resolved.toString(), allowedMirrorHosts);
                    }

                    if (resp == null || !resp.isSuccessful() || resp.body() == null) {
                        int code = resp != null ? resp.code() : 0;
                        throw new IllegalStateException("下载 APK 失败: HTTP " + code);
                    }

                    ResponseBody body = resp.body();
                    long totalBytes = body.contentLength();
                    if (totalBytes > MAX_APK_DOWNLOAD_BYTES) {
                        throw new IllegalStateException("APK 文件体积异常（超过 300MB 上限）");
                    }
                    long received = 0;
                    int lastPct = -1;
                    byte[] headerMagic = new byte[2];
                    int magicRead = 0;
                    MessageDigest sha256Digest = MessageDigest.getInstance("SHA-256");

                    try (InputStream is = body.byteStream();
                         FileOutputStream fos = new FileOutputStream(tmpFile)) {
                        byte[] buf = new byte[32768];
                        int n;
                        while ((n = is.read(buf)) != -1) {
                            Call cur = task.callRef.get();
                            if (task.cancelled.get() || destroyed.get() || (cur != null && cur.isCanceled())) {
                                throw new InterruptedException("Download cancelled");
                            }
                            if (received + n > MAX_APK_DOWNLOAD_BYTES) {
                                throw new IllegalStateException("APK 文件体积异常（超过 300MB 上限）");
                            }
                            for (int i = 0; i < n && magicRead < 2; i++) {
                                headerMagic[magicRead++] = buf[i];
                            }
                            sha256Digest.update(buf, 0, n);
                            fos.write(buf, 0, n);
                            received += n;
                            if (totalBytes > 0) {
                                int pct = (int) Math.max(0, Math.min(99, (received * 100L) / totalBytes));
                                if (pct != lastPct) {
                                    lastPct = pct;
                                    emitApkProgress(downloadId, "downloading", pct, null, null, null);
                                }
                            }
                        }
                        fos.flush();
                    }

                    if (task.cancelled.get() || destroyed.get()) {
                        throw new InterruptedException("Download cancelled");
                    }

                    if (magicRead < 2 || headerMagic[0] != 'P' || headerMagic[1] != 'K') {
                        throw new IllegalStateException("下载的文件不是有效的 APK 安装包");
                    }

                    String actualSha256 = bytesToHex(sha256Digest.digest());
                    if (expectedSha256 != null && !actualSha256.equalsIgnoreCase(expectedSha256)) {
                        throw new SecurityException("APK SHA-256 校验失败，已删除损坏或被篡改的文件");
                    }

                    // Verify package name & signing certificate before replacing finalFile
                    verifyApkFile(tmpFile, null);

                    if (task.cancelled.get() || destroyed.get()) {
                        throw new InterruptedException("Download cancelled");
                    }

                    if (finalFile.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        finalFile.delete();
                    }
                    if (!tmpFile.renameTo(finalFile)) {
                        throw new IllegalStateException("保存 APK 文件失败");
                    }

                    if (!isStrictlyInsideUpdatesDir(finalFile)) {
                        //noinspection ResultOfMethodCallIgnored
                        finalFile.delete();
                        throw new SecurityException("APK 存储路径校验失败");
                    }

                    lastVerifiedApkPath = finalFile.getCanonicalPath();
                    cleanupUpdatesDir(finalFile);
                    emitApkProgress(downloadId, "downloaded", 100, lastVerifiedApkPath, actualSha256, null);
                } catch (Exception ex) {
                    if (tmpFile.exists()) {
                        //noinspection ResultOfMethodCallIgnored
                        tmpFile.delete();
                    }
                    boolean isCancelled = task.cancelled.get();
                    if (isCancelled) {
                        // Event carries downloadId so JS listeners ignore cancelled stale tasks
                        emitApkProgress(downloadId, "cancelled", 0, null, null, null);
                    } else if (!destroyed.get()) {
                        emitApkProgress(
                            downloadId,
                            "error",
                            0,
                            null,
                            null,
                            ex.getMessage() != null ? ex.getMessage() : "APK 下载失败"
                        );
                    }
                } finally {
                    if (resp != null) {
                        try {
                            resp.close();
                        } catch (Exception ignored) {}
                    }
                    task.callRef.set(null);
                    activeApkTaskRef.compareAndSet(task, null);
                }
            });

            JSObject ack = new JSObject();
            ack.put("started", true);
            ack.put("downloadId", downloadId);
            call.resolve(ack);
        } catch (RejectedExecutionException ex) {
            activeApkTaskRef.compareAndSet(task, null);
            call.reject("下载队列已满，请稍后重试", ex);
        }
    }

    @PluginMethod
    public void cancelApkDownload(final PluginCall call) {
        String downloadId = call.getString("downloadId");
        DownloadTask current = activeApkTaskRef.get();
        if (current != null) {
            if (downloadId == null || downloadId.trim().isEmpty() || current.downloadId.equals(downloadId.trim())) {
                activeApkTaskRef.compareAndSet(current, null);
                current.cancel();
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void installApk(final PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !getContext().getPackageManager().canRequestPackageInstalls()) {
            try {
                Intent permIntent = new Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getContext().getPackageName())
                );
                permIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(permIntent);
            } catch (Exception ignored) {}
            JSObject res = new JSObject();
            res.put("installed", false);
            res.put("needsPermission", true);
            call.resolve(res);
            return;
        }

        String requestedPath = call.getString("filePath");
        String expectedSha256;
        try {
            expectedSha256 = normalizeSha256(call.getString("expectedSha256"));
        } catch (Exception ex) {
            call.reject(ex.getMessage() != null ? ex.getMessage() : "校验参数无效", ex);
            return;
        }

        String verifiedPath = lastVerifiedApkPath;
        String candidatePath = null;
        if (verifiedPath != null && !verifiedPath.trim().isEmpty() && new File(verifiedPath).exists()) {
            candidatePath = verifiedPath;
        } else if (requestedPath != null && !requestedPath.trim().isEmpty()) {
            candidatePath = requestedPath.trim();
        }

        if (candidatePath == null || candidatePath.isEmpty()) {
            call.reject("未找到已下载的 APK 安装包");
            return;
        }

        File apkFile = new File(candidatePath);
        if (!isStrictlyInsideUpdatesDir(apkFile) || !apkFile.getName().toLowerCase(Locale.ROOT).endsWith(".apk")) {
            call.reject("拒绝安装非受控路径的 APK 文件");
            return;
        }
        if (!apkFile.isFile()) {
            call.reject("APK 文件不存在，请重新下载");
            return;
        }

        try {
            // Re-verify package name, signing certificate, and optional expectedSha256 before launching installer
            verifyApkFile(apkFile, expectedSha256);
            lastVerifiedApkPath = apkFile.getCanonicalPath();
            Uri apkUri = FileProvider.getUriForFile(
                getContext(),
                getContext().getPackageName() + ".fileprovider",
                apkFile
            );
            Intent installIntent = new Intent(Intent.ACTION_VIEW);
            installIntent.setDataAndType(apkUri, "application/vnd.android.package-archive");
            installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(installIntent);
            JSObject res = new JSObject();
            res.put("installed", true);
            res.put("needsPermission", false);
            call.resolve(res);
        } catch (SecurityException ex) {
            //noinspection ResultOfMethodCallIgnored
            apkFile.delete();
            if (lastVerifiedApkPath != null) {
                try {
                    if (lastVerifiedApkPath.equals(apkFile.getCanonicalPath())) {
                        lastVerifiedApkPath = null;
                    }
                } catch (Exception ignored) {}
            }
            call.reject(ex.getMessage() != null ? ex.getMessage() : "APK 安全校验失败", ex);
        } catch (Exception ex) {
            call.reject(ex.getMessage() != null ? ex.getMessage() : "拉起系统安装器失败", ex);
        }
    }

    private void emitApkProgress(
        String downloadId,
        String stage,
        int progressPercent,
        String filePath,
        String sha256,
        String error
    ) {
        JSObject ev = new JSObject();
        ev.put("downloadId", downloadId);
        ev.put("stage", stage);
        ev.put("progressPercent", progressPercent);
        if (filePath != null) ev.put("filePath", filePath);
        if (sha256 != null) ev.put("sha256", sha256);
        if (error != null) ev.put("error", error);
        notifyListeners("apkDownloadProgress", ev);
    }
}
