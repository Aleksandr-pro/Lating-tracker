package kz.lating.tracker;

import android.app.Activity;
import android.app.ActivityManager;
import android.app.admin.DevicePolicyManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;

final class KioskController {
    private static final String PREFS = "kiosk";
    private static final String PAUSED = "paused";
    static boolean isOwner(Context c) {
        DevicePolicyManager d = (DevicePolicyManager) c.getSystemService(Context.DEVICE_POLICY_SERVICE);
        return d != null && d.isDeviceOwnerApp(c.getPackageName());
    }
    static boolean paused(Context c) { return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(PAUSED, false); }
    static void setPaused(Context c, boolean paused) { c.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(PAUSED, paused).commit(); }
    static boolean locked(Context c) {
        ActivityManager am = (ActivityManager) c.getSystemService(Context.ACTIVITY_SERVICE);
        return am != null && am.getLockTaskModeState() == ActivityManager.LOCK_TASK_MODE_LOCKED;
    }
    static boolean restricted(Context c) {
        ActivityManager am = (ActivityManager) c.getSystemService(Context.ACTIVITY_SERVICE);
        return am != null && am.getLockTaskModeState() != ActivityManager.LOCK_TASK_MODE_NONE;
    }
    static void start(Activity a) {
        if (!isOwner(a)) throw new IllegalStateException("Планшет не настроен как управляемое устройство.");
        DevicePolicyManager d = (DevicePolicyManager) a.getSystemService(Context.DEVICE_POLICY_SERVICE);
        ComponentName admin = new ComponentName(a, KioskAdminReceiver.class);
        d.setLockTaskPackages(admin, new String[]{a.getPackageName()});
        IntentFilter home = new IntentFilter(Intent.ACTION_MAIN);
        home.addCategory(Intent.CATEGORY_HOME);
        home.addCategory(Intent.CATEGORY_DEFAULT);
        d.addPersistentPreferredActivity(admin, home, new ComponentName(a, MainActivity.class));
        if (!locked(a)) a.startLockTask();
        setPaused(a, false);
    }
    static void stop(Activity a) {
        if (!isOwner(a)) throw new IllegalStateException("Планшет не настроен как управляемое устройство.");
        DevicePolicyManager d = (DevicePolicyManager) a.getSystemService(Context.DEVICE_POLICY_SERVICE);
        ComponentName admin = new ComponentName(a, KioskAdminReceiver.class);
        // Clear the persistent Home first: otherwise pressing Home just reopens this app.
        d.clearPackagePersistentPreferredActivities(admin, a.getPackageName());
        setPaused(a, true);
        if (locked(a)) a.stopLockTask();
    }
}
