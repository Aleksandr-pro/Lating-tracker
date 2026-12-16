package kz.lating.tracker;

import android.app.AlertDialog;
import android.content.Intent;
import android.text.InputType;
import android.widget.EditText;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "Kiosk")
public class KioskPlugin extends Plugin {
    @PluginMethod
    public void status(PluginCall call) {
        JSObject result = new JSObject();
        result.put("owner", KioskController.isOwner(getContext()));
        result.put("paused", KioskController.paused(getContext()));
        result.put("locked", KioskController.locked(getContext()));
        call.resolve(result);
    }
    @PluginMethod
    public void enable(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            try { KioskController.start(getActivity()); call.resolve(); }
            catch (Exception e) { call.reject("Не удалось включить киоск: " + e.getMessage()); }
        });
    }
    @PluginMethod
    public void exit(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            if (!KioskController.isOwner(getContext())) { call.reject("Устройство не настроено для киоска"); return; }
            EditText input = new EditText(getActivity());
            input.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_VARIATION_PASSWORD);
            AlertDialog dialog = new AlertDialog.Builder(getActivity())
                .setTitle("Выход из режима киоска")
                .setMessage("Введите PIN сотрудника")
                .setView(input).setNegativeButton("Отмена", (d, w) -> call.reject("Отменено"))
                .setPositiveButton("Выйти", null)
                .setOnCancelListener(d -> call.reject("Отменено"))
                .create();
            dialog.setOnShowListener(d -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
                // Separate offline kiosk PIN; it is not the server-side ADMIN_PIN.
                if (!"2525".contentEquals(input.getText())) { input.setError("Неверный PIN"); return; }
                try {
                    KioskController.stop(getActivity());
                    dialog.dismiss();
                    call.resolve();
                    Intent home = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    getActivity().startActivity(home);
                } catch (Exception e) { call.reject("Не удалось выйти: " + e.getMessage()); dialog.dismiss(); }
            }));
            dialog.show();
        });
    }
}
