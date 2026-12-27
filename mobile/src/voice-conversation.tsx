import React, { useEffect, useRef, useState } from "react";
import { Alert, AppState, Keyboard, Linking, StyleSheet, Text, View } from "react-native";
import { Camera } from "expo-camera";
import { NativeModule, requireOptionalNativeModule } from "expo";
import { Mic, PhoneOff, Volume2, VolumeX } from "lucide-react-native";
import { messageDisplayText } from "../../src/protocol/message-attachments";
import { TouchButton } from "./touch";
import { VoiceTurns, voiceReply } from "./voice-turns";

declare class Audio extends NativeModule<{
  pcm: (event: { id: string; pcm: string; playing: boolean }) => void;
  interrupted: (event: { id: string }) => void;
}> {
  start(id: string): Promise<void>;
  stop(id: string): Promise<void>;
  speak(id: string, text: string): Promise<void>;
  interrupt(id: string): Promise<void>;
};
const audio = requireOptionalNativeModule<Audio>("KTeamVoice");

export function confirmVoice(title: string, start: () => void) {
  if (!audio) return Alert.alert("需要更新客户端", "请安装包含语音模块的新版 KTeam。");
  Keyboard.dismiss();
  Alert.alert("与" + title + "语音对话", "手机会持续收音，语音经已配对电脑发送至豆包识别。停顿后文字自动发到此会话，系统将朗读回复。可随时开口打断或挂断。", [
    { text: "取消", style: "cancel" },
    { text: "开始对话", onPress: async () => {
      try {
        const permission = await Camera.requestMicrophonePermissionsAsync();
        if (permission.granted) start();
        else Alert.alert("需要麦克风权限", "请允许 KTeam 使用麦克风。", [
          { text: "取消", style: "cancel" }, { text: "打开设置", onPress: () => void Linking.openSettings() },
        ]);
      } catch { Alert.alert("无法访问麦克风"); }
    } },
  ]);
}

type Props = {
  roomId: string;
  messages: any[];
  jobs: any[];
  colors: Record<string, string>;
  call: (method: string, input: unknown, timeout: number) => Promise<any>;
  submit: (text: string, active: () => boolean) => Promise<string | undefined>;
  end: () => void;
};

const errors: Record<string, string> = {
  voice_asr_unconfigured: "请在电脑端开启语音识别，并将豆包流式识别设为默认服务。",
  voice_auth_failed: "豆包鉴权失败，请在电脑端检查语音密钥。",
  voice_quota_exceeded: "豆包语音额度不足或请求过多，请稍后再试。",
  integration_changed: "电脑端语音配置已更改，请重新开启对话。",
  voice_network_slow: "网络跟不上语音，请在连接稳定后重试。",
  voice_turn_limit: "单次讲话接近一分钟，请分成短句重试。刚才这段未发送。",
  voice_input: "麦克风或系统中文语音不可用，请检查权限、音频设备和系统语音设置。",
  voice_send: "消息未确认，请先核对会话。不会自动重发。",
  mobile_method_forbidden: "请升级已配对电脑上的 KTeam。",
};

export function VoiceConversation(props: Props) {
  const { roomId, messages, jobs, colors } = props;
  const latest = useRef(props);
  latest.current = props;
  const turns = useRef<VoiceTurns | null>(null);
  const hangup = useRef<() => void>(() => {});
  const interrupt = useRef<() => void>(() => {});
  const [origin, setOrigin] = useState<{ id: string; serial: number }>();
  const [status, setStatus] = useState({ phase: "连接豆包语音…", preview: "" });
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const speak = useRef<(text: string) => void>(() => {});

  useEffect(() => {
    if (!audio) { latest.current.end(); return; }
    const device = audio;
    let session = "";
    let live = true;
    let last = Date.now();
    let started = false;
    const request = (input: object) => latest.current.call("voice.stream", { ...input, session }, 18000);
    const stop = () => {
      if (!live) return;
      live = false;
      pipeline.close();
      if (session) {
        void device.stop(session).catch(() => {});
        void request({ action: "stop" }).catch(() => {});
      }
    };
    const fail = (error: unknown) => {
      if (!live) return;
      const reason = error instanceof Error ? error.message : "";
      stop();
      latest.current.end();
      Alert.alert("语音对话已结束", errors[reason] ?? "请检查电脑连接和豆包流式识别设置，再重新开启对话。");
    };
    hangup.current = () => { stop(); latest.current.end(); };
    interrupt.current = () => { if (live && session) void device.interrupt(session).catch(fail); };
    const pipeline = new VoiceTurns({
      request, fail,
      interrupt: () => interrupt.current(),
      update: (phase, preview) => setStatus(old => old.phase === phase && old.preview === preview ? old : { phase, preview }),
      submit: async (text, serial) => {
        const id = await latest.current.submit(text, () => live && AppState.currentState === "active");
        if (!live) return;
        if (!id) throw Error("voice_send");
        setOrigin({ id, serial });
      },
    });
    turns.current = pipeline;
    speak.current = text => {
      if (!live || !session) return;
      pipeline.speaking(text);
      void device.speak(session, text).catch(fail);
    };
    const frames = device.addListener("pcm", event => {
      if (!live || event.id !== session) return;
      last = Date.now();
      setPlaying(event.playing);
      try { pipeline.push(event.pcm, event.playing); } catch (error) { fail(error); }
    });
    const interruption = device.addListener("interrupted", event => {
      if (event.id === session) fail(Error("voice_input"));
    });
    const state = AppState.addEventListener("change", value => {
      if (value !== "active") hangup.current();
    });
    const watchdog = setInterval(() => {
      if (started && Date.now() - last > 3000) fail(Error("voice_input"));
    }, 1000);
    void latest.current.call("voice.stream", { action: "prepare", roomId }, 10000).then(async result => {
      session = result.session;
      if (!live) { void request({ action: "stop" }).catch(() => {}); return; }
      if (AppState.currentState !== "active") { hangup.current(); return; }
      try { await device.start(session); } catch { throw Error("voice_input"); }
      if (!live) { await device.stop(session); return; }
      started = true;
      last = Date.now();
      setStatus({ phase: "正在听", preview: "" });
    }).catch(fail);
    return () => {
      stop();
      clearInterval(watchdog);
      frames.remove();
      interruption.remove();
      state.remove();
    };
  }, [roomId]);

  useEffect(() => {
    if (!origin) return;
    const message = voiceReply(roomId, origin.id, jobs, messages);
    if (!message) return;
    setOrigin(undefined);
    if (muted || !turns.current?.mayPlay(origin.serial)) return;
    const text = messageDisplayText(message).replace(/```[\s\S]*?```/g, "代码见消息")
      .replace(/https?:\/\/\S+/g, "链接见消息").trim().slice(0, 1200);
    if (text) speak.current(text);
  }, [origin, jobs, messages, muted, roomId]);

  const Speaker = muted ? VolumeX : Volume2;
  return <View style={[styles.bar, { backgroundColor: colors.panel }]}>
    <Mic size={21} color={colors.green} />
    <View style={{ flex: 1 }}>
      <Text style={{ color: colors.text, fontWeight: "600" }}>{playing ? "正在播报 · 开口打断" : status.phase}</Text>
      <Text numberOfLines={2} style={{ color: colors.muted, fontSize: 13 }}>
        {status.preview || (origin ? "等待回复，可继续说" : "豆包识别 · 停顿自动发送")}
      </Text>
    </View>
    <TouchButton accessibilityRole="button" accessibilityLabel={muted ? "开启播报" : "关闭播报"}
      style={styles.button} onPress={() => { if (!muted) interrupt.current(); setMuted(!muted); }}>
      <Speaker size={22} color={colors.text} />
    </TouchButton>
    <TouchButton accessibilityRole="button" accessibilityLabel="结束语音对话"
      style={[styles.button, { backgroundColor: "#c2383e" }]} onPress={() => hangup.current()}>
      <PhoneOff size={20} color="#fff" />
    </TouchButton>
  </View>;
}

const styles = StyleSheet.create({
  bar: { flexDirection: "row", alignItems: "center", gap: 8, padding: 10, paddingLeft: 16, margin: 10, borderRadius: 24 },
  button: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
});
