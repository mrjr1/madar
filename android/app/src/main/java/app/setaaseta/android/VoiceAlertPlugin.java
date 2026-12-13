// Conteúdo BOALI · Boali & co — Seta a Seta (Android)
package app.setaaseta.android;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * Voz dos avisos pelo sintetizador do Android (fala com a tela apagada e com outro app na frente).
 * Abaixa a música enquanto fala e devolve o volume depois. Mesmos métodos do plugin do iPhone: speak e voices.
 */
@CapacitorPlugin(name = "VoiceAlert")
public class VoiceAlertPlugin extends Plugin {
    private TextToSpeech tts;
    private boolean ready, failed;
    private final List<PluginCall> waiting = new ArrayList<>();
    private final Handler main = new Handler(Looper.getMainLooper());
    private AudioManager audio;
    private AudioFocusRequest focus;
    private AudioAttributes attrs;
    private int seq, pending;

    @Override public void load() {
        audio = (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE);
        attrs = new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build();
        focus = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK).setAudioAttributes(attrs).build();
        tts = new TextToSpeech(getContext().getApplicationContext(), status -> main.post(() -> {
            ready = status == TextToSpeech.SUCCESS; failed = !ready;
            if (ready) {
                try { tts.setAudioAttributes(attrs); tts.setLanguage(new Locale("pt", "BR")); } catch (Exception ignored) {}
                tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                    @Override public void onStart(String id) {}
                    @Override public void onDone(String id) { done(); }
                    @Override public void onError(String id) { done(); }
                    @Override public void onStop(String id, boolean interrupted) { done(); }
                });
            }
            List<PluginCall> w = new ArrayList<>(waiting);
            waiting.clear();
            for (PluginCall c : w) { if ("voices".equals(c.getMethodName())) voices(c); else speak(c); }
        }));
    }

    private void done() {
        main.post(() -> {
            if (pending > 0) pending--;
            if (pending == 0) main.postDelayed(() -> { if (pending == 0) try { audio.abandonAudioFocusRequest(focus); } catch (Exception ignored) {} }, 400);
        });
    }

    @PluginMethod public void speak(PluginCall call) {
        main.post(() -> {
            if (failed) { call.reject("Voz indisponível neste aparelho"); return; }
            if (!ready) { waiting.add(call); return; }
            String text = call.getString("text", "");
            if (text == null || text.isEmpty()) { call.resolve(); return; }
            String voiceId = call.getString("voice", null);
            try {
                if (voiceId != null) { Set<Voice> vs = tts.getVoices(); if (vs != null) for (Voice v : vs) if (voiceId.equals(v.getName())) { tts.setVoice(v); break; } }
                Double rate = call.getDouble("rate", 1.05);
                tts.setSpeechRate(rate == null ? 1.05f : rate.floatValue());
                boolean flush = Boolean.TRUE.equals(call.getBoolean("flush", false));
                if (flush) pending = 0;
                pending++;
                audio.requestAudioFocus(focus);
                Bundle b = new Bundle();
                b.putInt(TextToSpeech.Engine.KEY_PARAM_STREAM, AudioManager.STREAM_MUSIC);
                tts.speak(text, flush ? TextToSpeech.QUEUE_FLUSH : TextToSpeech.QUEUE_ADD, b, "s" + (++seq));
                call.resolve();
            } catch (Exception e) { call.reject("Erro na voz: " + e.getMessage()); }
        });
    }

    @PluginMethod public void voices(PluginCall call) {
        main.post(() -> {
            JSObject out = new JSObject();
            JSArray arr = new JSArray();
            if (!ready && !failed) { waiting.add(call); return; }
            try {
                Set<Voice> vs = ready ? tts.getVoices() : null;
                if (vs != null) for (Voice v : vs) {
                    if (v.getLocale() == null || v.isNetworkConnectionRequired()) continue; // só vozes que funcionam sem internet
                    if (v.getFeatures() != null && v.getFeatures().contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)) continue;
                    JSObject o = new JSObject();
                    o.put("id", v.getName());
                    o.put("name", v.getLocale().getDisplayLanguage(new Locale("pt", "BR")) + " · " + v.getName());
                    o.put("lang", v.getLocale().toLanguageTag());
                    o.put("quality", v.getQuality() >= Voice.QUALITY_VERY_HIGH ? 3 : v.getQuality() >= Voice.QUALITY_HIGH ? 2 : 1);
                    arr.put(o);
                }
            } catch (Exception ignored) {}
            out.put("voices", arr);
            call.resolve(out);
        });
    }

    @Override protected void handleOnDestroy() {
        try { if (tts != null) tts.shutdown(); } catch (Exception ignored) {}
    }
}
