package kz.lating.tracker;

import android.app.AlertDialog;
import android.app.PendingIntent;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.provider.Settings;
import android.os.Build;
import android.text.InputType;
import android.widget.EditText;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONArray;
import org.json.JSONObject;

/** Updates are sourced exclusively from the public official Android GitHub release. */
@CapacitorPlugin(name = "TabletUpdate")
public class UpdatePlugin extends Plugin {
    private static final String API = "https://api.github.com/repos/Aleksandr-pro/Lating-tracker/releases/latest";
    private static final String DOWNLOAD = "https://github.com/Aleksandr-pro/Lating-tracker/releases/download/";
    private static final long MAX_APK = 64L * 1024 * 1024;
    private static final AtomicBoolean INSTALLING = new AtomicBoolean(false);

    private static final class Release {
        final int code; final String version; final String url;
        Release(int code, String version, String url) { this.code = code; this.version = version; this.url = url; }
    }
    private static HttpURLConnection open(String address) throws Exception {
        for (int i = 0; i < 6; i++) {
            URL url = new URL(address);
            String host = url.getHost().toLowerCase(java.util.Locale.ROOT);
            if (!"https".equals(url.getProtocol()) || url.getUserInfo() != null || url.getPort() != -1 ||
                !(host.equals("api.github.com") || host.equals("github.com") || host.equals("release-assets.githubusercontent.com") || host.equals("objects.githubusercontent.com")))
                throw new SecurityException("Недоверенный адрес загрузки");
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(15000); conn.setReadTimeout(30000);
            conn.setRequestProperty("User-Agent", "Lating-Tracker-Android");
            conn.setRequestProperty("Accept", "application/vnd.github+json");
            int status = conn.getResponseCode();
            if (status >= 300 && status < 400) {
                String next = conn.getHeaderField("Location"); conn.disconnect();
                if (next == null) throw new IllegalStateException("Пустой адрес перенаправления");
                address = new URL(url, next).toString(); continue;
            }
            if (status != 200) { conn.disconnect(); throw new IllegalStateException("Сервер обновлений ответил " + status); }
            return conn;
        }
        throw new IllegalStateException("Слишком много перенаправлений");
    }
    private static byte[] readLimited(InputStream in, int limit) throws Exception {
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        byte[] buf = new byte[8192]; int n;
        while ((n = in.read(buf)) != -1) { if (out.size() + n > limit) throw new IllegalStateException("Ответ слишком большой"); out.write(buf, 0, n); }
        return out.toByteArray();
    }
    private Release latest() throws Exception {
        HttpURLConnection conn = open(API);
        JSONObject data;
        try (InputStream in = conn.getInputStream()) { data = new JSONObject(new String(readLimited(in, 1024 * 1024), StandardCharsets.UTF_8)); }
        finally { conn.disconnect(); }
        String tag = data.optString("tag_name");
        if (data.optBoolean("draft") || data.optBoolean("prerelease") || !tag.matches("v1\\.0\\.[1-9][0-9]{0,8}"))
            throw new IllegalStateException("Не найден официальный релиз Android");
        int code = Integer.parseInt(tag.substring("v1.0.".length()));
        String version = tag.substring(1);
        String filename = "lating-tracker-" + version + ".apk";
        String url = DOWNLOAD + tag + "/" + filename;
        JSONArray assets = data.getJSONArray("assets");
        for (int i = 0; i < assets.length(); i++) {
            JSONObject asset = assets.getJSONObject(i);
            if (filename.equals(asset.optString("name")) && url.equals(asset.optString("browser_download_url"))) return new Release(code, version, url);
        }
        throw new IllegalStateException("В релизе нет подписанного APK");
    }
    private long installedCode() throws Exception {
        PackageInfo info = getContext().getPackageManager().getPackageInfo(getContext().getPackageName(), 0);
        return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
    }
    @PluginMethod public void check(PluginCall call) {
        new Thread(() -> {
            try {
                Release r = latest(); JSObject out = new JSObject();
                out.put("available", r.code > installedCode()); out.put("version", r.version);
                out.put("installing", INSTALLING.get());
                String result = getContext().getSharedPreferences("updater", 0).getString("result", "");
                out.put("result", result); call.resolve(out);
            } catch (Exception e) { call.reject("Проверка обновлений недоступна: " + e.getMessage()); }
        }).start();
    }
    @PluginMethod public void install(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!KioskController.isOwner(getContext()) && KioskController.restricted(getContext())) {
                call.reject("Для подтверждения обновления снимите закрепление экрана и повторите установку."); return;
            }
            if (INSTALLING.get()) { call.reject("Обновление уже устанавливается."); return; }
            EditText pin = new EditText(getActivity());
            pin.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_VARIATION_PASSWORD);
            AlertDialog dialog = new AlertDialog.Builder(getActivity()).setTitle("Установить обновление")
                .setMessage("Введите PIN сотрудника. Приложение ненадолго перезапустится.")
                .setView(pin).setNegativeButton("Отмена", (d, w) -> call.reject("Отменено"))
                .setPositiveButton("Установить", null).setOnCancelListener(d -> call.reject("Отменено")).create();
            dialog.setOnShowListener(d -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
                if (!"2525".contentEquals(pin.getText())) { pin.setError("Неверный PIN"); return; }
                dialog.dismiss();
                // Android 8+ requires explicit per-app permission for normal (non-device-owner) installs.
                if (!KioskController.isOwner(getContext()) && Build.VERSION.SDK_INT >= 26 &&
                    !getContext().getPackageManager().canRequestPackageInstalls()) {
                    showInstallPermission(call);
                    return;
                }
                if (!INSTALLING.compareAndSet(false, true)) { call.reject("Обновление уже устанавливается."); return; }
                new Thread(() -> installRelease(call)).start();
            }));
            dialog.show();
        });
    }
    private void showInstallPermission(PluginCall call) {
        new AlertDialog.Builder(getActivity())
            .setTitle("Разрешите установку обновлений")
            .setMessage("На следующем экране включите разрешение для этого приложения, затем вернитесь и снова нажмите «Установить».")
            .setNegativeButton("Отмена", (d, w) -> call.reject("Отменено"))
            .setOnCancelListener(d -> call.reject("Отменено"))
            .setPositiveButton("Открыть настройки", (d, w) -> {
                try {
                    Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + getContext().getPackageName()));
                    getActivity().startActivity(settings);
                    JSObject result = new JSObject(); result.put("permissionRequired", true); call.resolve(result);
                } catch (RuntimeException e) {
                    call.reject("Не удалось открыть разрешение установки: " + e.getMessage());
                }
            }).show();
    }
    @SuppressWarnings("deprecation")
    private void verifyApk(File file, Release release) throws Exception {
        PackageManager pm = getContext().getPackageManager();
        PackageInfo candidate = pm.getPackageArchiveInfo(file.getAbsolutePath(), PackageManager.GET_SIGNATURES);
        PackageInfo installed = pm.getPackageInfo(getContext().getPackageName(), PackageManager.GET_SIGNATURES);
        if (candidate == null || !getContext().getPackageName().equals(candidate.packageName) ||
            (Build.VERSION.SDK_INT >= 28 ? candidate.getLongVersionCode() : candidate.versionCode) != release.code ||
            release.code <= installedCode() || candidate.signatures == null || installed.signatures == null ||
            !Arrays.equals(candidate.signatures, installed.signatures))
            throw new SecurityException("APK не прошёл проверку пакета, версии или подписи");
    }
    private void installRelease(PluginCall call) {
        File file = new File(getContext().getCacheDir(), "tablet-update.apk");
        PackageInstaller installer = getContext().getPackageManager().getPackageInstaller();
        int id = -1;
        try {
            getContext().getSharedPreferences("updater", 0).edit().remove("result").apply();
            Release r = latest();
            if (r.code <= installedCode()) throw new IllegalStateException("Уже установлена последняя версия");
            HttpURLConnection conn = open(r.url);
            try (InputStream in = conn.getInputStream(); FileOutputStream out = new FileOutputStream(file)) {
                byte[] buf = new byte[65536]; long total = 0; int n;
                while ((n = in.read(buf)) != -1) { total += n; if (total > MAX_APK) throw new IllegalStateException("APK слишком большой"); out.write(buf, 0, n); }
                out.getFD().sync();
            } finally { conn.disconnect(); }
            verifyApk(file, r);
            PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
            params.setAppPackageName(getContext().getPackageName());
            id = installer.createSession(params);
            try (PackageInstaller.Session session = installer.openSession(id)) {
                try (InputStream in = new java.io.FileInputStream(file);
                     OutputStream out = session.openWrite("base.apk", 0, file.length())) {
                    byte[] buffer = new byte[65536]; int n;
                    while ((n = in.read(buffer)) != -1) out.write(buffer, 0, n);
                    session.fsync(out);
                }
                Intent result = new Intent(getContext(), UpdateReceiver.class).setAction("kz.lating.tracker.UPDATE_RESULT");
                int flags = PendingIntent.FLAG_UPDATE_CURRENT;
                if (Build.VERSION.SDK_INT >= 31) flags |= PendingIntent.FLAG_MUTABLE;
                PendingIntent pending = PendingIntent.getBroadcast(getContext(), id, result, flags);
                session.commit(pending.getIntentSender());
            }
            JSObject result = new JSObject(); result.put("started", true); call.resolve(result);
        } catch (Exception e) {
            if (id >= 0) try { installer.abandonSession(id); } catch (Exception ignored) {}
            INSTALLING.set(false); call.reject("Не удалось установить обновление: " + e.getMessage());
        } finally { if (file.exists()) file.delete(); }
    }
    static void finished() { INSTALLING.set(false); }
}
