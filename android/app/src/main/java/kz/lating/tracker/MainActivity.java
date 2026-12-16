package kz.lating.tracker;

import android.os.Bundle;
import android.util.Log;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override public void onCreate(Bundle savedInstanceState) {
        registerPlugin(KioskPlugin.class);
        registerPlugin(UpdatePlugin.class);
        super.onCreate(savedInstanceState);
    }
    @Override public void onResume() {
        super.onResume();
        if (KioskController.isOwner(this) && !KioskController.paused(this)) {
            try { KioskController.start(this); }
            catch (RuntimeException e) { Log.e("Kiosk", "Не удалось включить киоск", e); }
        }
    }
}
