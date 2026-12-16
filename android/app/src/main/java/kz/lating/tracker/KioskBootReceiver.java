package kz.lating.tracker;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public class KioskBootReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        if ((Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction()) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(intent.getAction())) && KioskController.isOwner(context) && !KioskController.paused(context)) {
            Intent launch = new Intent(context, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try { context.startActivity(launch); } catch (RuntimeException ignored) {
                // Some Android versions/OEMs restrict background launches; persistent Home is the fallback.
            }
        }
    }
}
