package com.chatone.app;

import android.app.Activity;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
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
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import okhttp3.Call;
import okhttp3.Headers;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import okhttp3.ResponseBody;

@CapacitorPlugin(name = "ChatOneNative")
public class ChatOneNativePlugin extends Plugin {

    private static final int MAX_PICK_FILE_BYTES = 25 * 1024 * 1024;
    private static final int MAX_ERROR_BODY_CHARS = 8192;

    private final ExecutorService executor = Executors.newCachedThreadPool();
    private final Map<String, Call> activeStreams = new ConcurrentHashMap<>();
    private final Map<String, Boolean> abortedStreams = new ConcurrentHashMap<>();
    private volatile Call activeApkDownloadCall = null;
    private volatile boolean apkDownloadCancelled = false;
    private volatile String lastDownloadedApkPath = null;

    private final OkHttpClient baseClient = new OkHttpClient.Builder()
        .connectTimeout(25, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .build();

    @Override
    protected void handleOnDestroy() {
        for (Call call : activeStreams.values()) {
            try {
                call.cancel();
            } catch (Exception ignored) {}
        }
        activeStreams.clear();
        abortedStreams.clear();
        if (activeApkDownloadCall != null) {
            try {
                activeApkDownloadCall.cancel();
            } catch (Exception ignored) {}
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
                obj.put(name.toLowerCase(), headers.value(i));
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

    @PluginMethod
    public void request(final PluginCall call) {
        final String url = call.getString("url");
        if (url == null || url.trim().isEmpty()) {
            call.reject("URL is required");
            return;
        }
        final String method = call.getString("method", "GET").toUpperCase();
        final JSObject headersObj = call.getObject("headers");
        final String bodyText = call.getString("body");
        final String bodyBase64 = call.getString("bodyBase64");
        final String responseType = call.getString("responseType", "text");
        final int timeoutMs = call.getInt("timeoutMs", 30000);

        executor.submit(() -> {
            try {
                Headers headers = buildHeaders(headersObj);
                RequestBody reqBody = buildRequestBody(method, bodyText, bodyBase64, headers);
                Request req = new Request.Builder()
                    .url(url.trim())
                    .headers(headers)
                    .method(method, reqBody)
                    .build();

                try (Response resp = clientWithTimeout(timeoutMs).newCall(req).execute()) {
                    JSObject result = new JSObject();
                    int code = resp.code();
                    result.put("status", code);
                    result.put("ok", code >= 200 && code < 300);
                    result.put("headers", headersToJSObject(resp.headers()));

                    ResponseBody respBody = resp.body();
                    if ("base64".equalsIgnoreCase(responseType)) {
                        byte[] bytes = respBody != null ? respBody.bytes() : new byte[0];
                        result.put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP));
                        result.put("text", "");
                    } else {
                        String text = respBody != null ? respBody.string() : "";
                        result.put("text", text);
                    }
                    call.resolve(result);
                }
            } catch (Exception ex) {
                call.reject(ex.getMessage() != null ? ex.getMessage() : ex.getClass().getSimpleName(), ex);
            }
        });
    }

    @PluginMethod
    public void startStream(final PluginCall call) {
        final String requestId = call.getString("requestId");
        final String url = call.getString("url");
        if (requestId == null || requestId.isEmpty() || url == null || url.trim().isEmpty()) {
            call.reject("requestId and url are required");
            return;
        }
        final String method = call.getString("method", "POST").toUpperCase();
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

            Call okCall = clientWithTimeout(timeoutMs).newCall(req);
            activeStreams.put(requestId, okCall);

            JSObject ack = new JSObject();
            ack.put("started", true);
            call.resolve(ack);

            executor.submit(() -> runStreamCall(requestId, okCall));
        } catch (Exception ex) {
            activeStreams.remove(requestId);
            call.reject(ex.getMessage() != null ? ex.getMessage() : "Failed to start stream", ex);
        }
    }

    private void runStreamCall(String requestId, Call okCall) {
        try (Response resp = okCall.execute()) {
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

            JSObject endEv = new JSObject();
            endEv.put("requestId", requestId);
            endEv.put("type", "end");
            endEv.put("aborted", Boolean.TRUE.equals(abortedStreams.get(requestId)) || okCall.isCanceled());
            notifyListeners("streamEvent", endEv);
        } catch (Exception ex) {
            boolean aborted = Boolean.TRUE.equals(abortedStreams.get(requestId)) || okCall.isCanceled();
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
            String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase() : "";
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
        executor.submit(() -> {
            try {
                JSArray files = new JSArray();
                ClipData clip = data.getClipData();
                if (clip != null && clip.getItemCount() > 0) {
                    for (int i = 0; i < clip.getItemCount(); i++) {
                        Uri uri = clip.getItemAt(i).getUri();
                        if (uri != null) {
                            JSObject fileObj = readUriToJSObject(uri);
                            if (fileObj != null) files.put(fileObj);
                        }
                    }
                } else if (data.getData() != null) {
                    JSObject fileObj = readUriToJSObject(data.getData());
                    if (fileObj != null) files.put(fileObj);
                }
                JSObject out = new JSObject();
                out.put("files", files);
                call.resolve(out);
            } catch (Exception ex) {
                call.reject(ex.getMessage() != null ? ex.getMessage() : "读取所选文件失败", ex);
            }
        });
    }

    private JSObject readUriToJSObject(Uri uri) throws Exception {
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
        String mimeType = resolver.getType(uri);
        if (mimeType == null || mimeType.trim().isEmpty()) {
            mimeType = "application/octet-stream";
        }
        byte[] bytes;
        try (InputStream is = resolver.openInputStream(uri);
             ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
            if (is == null) return null;
            byte[] buf = new byte[16384];
            int total = 0;
            int n;
            while ((n = is.read(buf)) != -1) {
                total += n;
                if (total > MAX_PICK_FILE_BYTES) {
                    throw new IllegalStateException("文件 \"" + name + "\" 超过 25MB 限制");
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

    @PluginMethod
    public void downloadApk(final PluginCall call) {
        final String url = call.getString("url");
        if (url == null || url.trim().isEmpty()) {
            call.reject("APK download url is required");
            return;
        }
        String rawName = call.getString("fileName", "ChatOne-update.apk");
        final String safeName = rawName.replaceAll("[^a-zA-Z0-9._-]", "_");

        if (activeApkDownloadCall != null) {
            try {
                activeApkDownloadCall.cancel();
            } catch (Exception ignored) {}
        }
        apkDownloadCancelled = false;

        JSObject ack = new JSObject();
        ack.put("started", true);
        call.resolve(ack);

        executor.submit(() -> {
            File updatesDir = new File(getContext().getCacheDir(), "updates");
            if (!updatesDir.exists()) {
                updatesDir.mkdirs();
            }
            File finalFile = new File(updatesDir, safeName.endsWith(".apk") ? safeName : safeName + ".apk");
            File tmpFile = new File(updatesDir, finalFile.getName() + ".download");
            if (tmpFile.exists()) tmpFile.delete();

            emitApkProgress("downloading", 0, null, null);

            try {
                Request req = new Request.Builder()
                    .url(url.trim())
                    .header("User-Agent", "ChatOne-Android")
                    .get()
                    .build();
                Call dlCall = baseClient.newBuilder()
                    .connectTimeout(30, TimeUnit.SECONDS)
                    .readTimeout(120, TimeUnit.SECONDS)
                    .build()
                    .newCall(req);
                activeApkDownloadCall = dlCall;

                try (Response resp = dlCall.execute()) {
                    if (!resp.isSuccessful() || resp.body() == null) {
                        throw new IllegalStateException("下载 APK 失败: HTTP " + resp.code());
                    }
                    ResponseBody body = resp.body();
                    long totalBytes = body.contentLength();
                    long received = 0;
                    int lastPct = -1;
                    byte[] headerMagic = new byte[2];
                    int magicRead = 0;

                    try (InputStream is = body.byteStream();
                         FileOutputStream fos = new FileOutputStream(tmpFile)) {
                        byte[] buf = new byte[32768];
                        int n;
                        while ((n = is.read(buf)) != -1) {
                            if (apkDownloadCancelled || dlCall.isCanceled()) {
                                throw new InterruptedException("Download cancelled");
                            }
                            for (int i = 0; i < n && magicRead < 2; i++) {
                                headerMagic[magicRead++] = buf[i];
                            }
                            fos.write(buf, 0, n);
                            received += n;
                            if (totalBytes > 0) {
                                int pct = (int) Math.max(0, Math.min(99, (received * 100L) / totalBytes));
                                if (pct != lastPct) {
                                    lastPct = pct;
                                    emitApkProgress("downloading", pct, null, null);
                                }
                            }
                        }
                        fos.flush();
                    }

                    if (magicRead < 2 || headerMagic[0] != 'P' || headerMagic[1] != 'K') {
                        throw new IllegalStateException("下载的文件不是有效的 APK 安装包");
                    }

                    if (finalFile.exists()) finalFile.delete();
                    if (!tmpFile.renameTo(finalFile)) {
                        throw new IllegalStateException("保存 APK 文件失败");
                    }
                    lastDownloadedApkPath = finalFile.getAbsolutePath();
                    emitApkProgress("downloaded", 100, lastDownloadedApkPath, null);
                }
            } catch (Exception ex) {
                if (tmpFile.exists()) tmpFile.delete();
                if (apkDownloadCancelled) {
                    emitApkProgress("cancelled", 0, null, null);
                } else {
                    emitApkProgress("error", 0, null, ex.getMessage() != null ? ex.getMessage() : "APK 下载失败");
                }
            } finally {
                activeApkDownloadCall = null;
            }
        });
    }

    @PluginMethod
    public void cancelApkDownload(final PluginCall call) {
        apkDownloadCancelled = true;
        if (activeApkDownloadCall != null) {
            try {
                activeApkDownloadCall.cancel();
            } catch (Exception ignored) {}
            activeApkDownloadCall = null;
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
        String path = (requestedPath != null && !requestedPath.trim().isEmpty()) ? requestedPath : lastDownloadedApkPath;
        if (path == null || path.trim().isEmpty()) {
            call.reject("未找到已下载的 APK 安装包");
            return;
        }
        File apkFile = new File(path);
        if (!apkFile.exists()) {
            call.reject("APK 文件不存在，请重新下载");
            return;
        }

        try {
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
        } catch (Exception ex) {
            call.reject(ex.getMessage() != null ? ex.getMessage() : "拉起系统安装器失败", ex);
        }
    }

    private void emitApkProgress(String stage, int progressPercent, String filePath, String error) {
        JSObject ev = new JSObject();
        ev.put("stage", stage);
        ev.put("progressPercent", progressPercent);
        if (filePath != null) ev.put("filePath", filePath);
        if (error != null) ev.put("error", error);
        notifyListeners("apkDownloadProgress", ev);
    }
}
