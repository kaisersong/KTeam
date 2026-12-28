package expo.modules.kteamvoice

import android.annotation.SuppressLint
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.util.Base64
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.Locale
import kotlin.concurrent.thread

class KTeamVoiceModule : Module() {
  @Volatile private var active: String? = null
  @Volatile private var speech: TextToSpeech? = null
  private var recorder: AudioRecord? = null
  private var echo: AcousticEchoCanceler? = null
  private var manager: AudioManager? = null
  private var previousMode = AudioManager.MODE_NORMAL
  private var ready = false
  private var pending: String? = null

  override fun definition() = ModuleDefinition {
    Name("KTeamVoice")
    Events("pcm", "interrupted")
    AsyncFunction("start") { id: String -> begin(id) }
    AsyncFunction("stop") { id: String -> end(id) }
    AsyncFunction("speak") { id: String, text: String -> play(id, text) }
    AsyncFunction("interrupt") { id: String -> play(id, null) }
    OnActivityEntersBackground { end(active) }
    OnDestroy { end(active) }
  }

  @Synchronized
  @SuppressLint("MissingPermission")
  private fun begin(id: String) {
    end(active)
    val context = requireNotNull(appContext.reactContext)
    val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
    active = id
    try {
      previousMode = audio.mode
      manager = audio
      audio.mode = AudioManager.MODE_IN_COMMUNICATION
      val channel = AudioFormat.CHANNEL_IN_MONO
      val encoding = AudioFormat.ENCODING_PCM_16BIT
      val size = AudioRecord.getMinBufferSize(16000, channel, encoding)
      check(size > 0)
      val mic = AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION, 16000,
        channel, encoding, maxOf(size * 2, 12800))
      recorder = mic
      check(mic.state == AudioRecord.STATE_INITIALIZED)
      if (AcousticEchoCanceler.isAvailable()) {
        echo = AcousticEchoCanceler.create(mic.audioSessionId)
        echo?.setEnabled(true)
      }
      speech = TextToSpeech(context) { status ->
        Handler(Looper.getMainLooper()).post { initVoice(id, status) }
      }
      mic.startRecording()
      check(mic.recordingState == AudioRecord.RECORDSTATE_RECORDING)
      thread(name = "KTeamVoice") {
        val bytes = ByteArray(3200)
        try {
          while (active == id) {
            var offset = 0
            while (offset < bytes.size && active == id) {
              val n = mic.read(bytes, offset, bytes.size - offset, AudioRecord.READ_BLOCKING)
              check(n > 0)
              offset += n
            }
            if (active == id) sendEvent("pcm", mapOf("id" to id,
              "pcm" to Base64.encodeToString(bytes, Base64.NO_WRAP), "playing" to (speech?.isSpeaking == true)))
          }
        } catch (_: Exception) {
          failed(id)
        }
      }
    } catch (e: Exception) {
      end(id)
      throw e
    }
  }

  @Synchronized
  private fun initVoice(id: String, status: Int) {
    if (active != id) return
    val tts = speech ?: return
    if (status != TextToSpeech.SUCCESS || tts.setLanguage(Locale.SIMPLIFIED_CHINESE) < 0) {
      failed(id)
      return
    }
    tts.setAudioAttributes(AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
      .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build())
    ready = true
    pending?.let { play(id, it) }
  }

  @Synchronized
  private fun play(id: String, text: String?) {
    if (active != id) return
    pending = if (ready) null else text
    if (text == null) speech?.stop()
    else if (ready && speech?.speak(text, TextToSpeech.QUEUE_FLUSH, null, id) == TextToSpeech.ERROR) failed(id)
  }

  @Synchronized
  private fun failed(id: String) {
    if (active != id) return
    end(id)
    sendEvent("interrupted", mapOf("id" to id))
  }

  @Synchronized
  private fun end(id: String?) {
    if (id == null || active != id) return
    active = null
    ready = false
    pending = null
    speech?.stop()
    speech?.shutdown()
    speech = null
    runCatching { recorder?.stop() }
    echo?.release()
    echo = null
    recorder?.release()
    recorder = null
    manager?.mode = previousMode
    manager = null
  }
}
