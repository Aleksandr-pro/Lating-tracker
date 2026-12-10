package kz.lating.tracker;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

/**
 * Основная активность: приложение работает как WebView-обёртка над PWA,
 * весь интерфейс и логика находятся в web/.
 */
public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
    }
}
