// Conteúdo BOALI · Boali & co — Seta a Seta (Android)
package app.setaaseta.android;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // plugins próprios do app (os mesmos nomes do iPhone, para a página ser a mesma)
        registerPlugin(VoiceAlertPlugin.class);
        registerPlugin(TripperPlugin.class);
        registerPlugin(NavPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
