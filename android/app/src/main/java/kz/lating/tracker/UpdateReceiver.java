package kz.lating.tracker;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.widget.Toast;

public class UpdateReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        String message;
        if (status == PackageInstaller.STATUS_SUCCESS) message = "Обновление установлено";
        else if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            // Never leave lock task without the employee's PIN.
            Intent confirmation = intent.getParcelableExtra(Intent.EXTRA_INTENT);
            if (!KioskController.restricted(context) && confirmation != null) {
                try {
                    confirmation.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    context.startActivity(confirmation);
                    return; // Wait for the final installer result.
                } catch (RuntimeException ignored) { /* report failure below */ }
            }
            int session = intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1);
            if (session >= 0) try { context.getPackageManager().getPackageInstaller().abandonSession(session); } catch (Exception ignored) {}
            message = "Android требует подтверждение. Снимите закрепление экрана или выйдите из киоска по PIN и попробуйте снова.";
        } else message = "Не удалось установить обновление: " + intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
        context.getSharedPreferences("updater", 0).edit().putString("result", message).apply();
        UpdatePlugin.finished();
        Toast.makeText(context, message, Toast.LENGTH_LONG).show();
    }
}
