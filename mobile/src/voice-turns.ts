import { Buffer } from "buffer";

type Packet = { action: "start" | "audio" | "finish"; id?: string; sequence?: number; pcm?: string };
type Turn = { frames: string[]; ended: boolean; serial: number };

export function level(pcm: string) {
  const data = Buffer.from(pcm, "base64");
  if (data.length !== 3200) throw Error("voice_audio_invalid");
  let power = 0;
  for (let offset = 0; offset < data.length; offset += 2) power += data.readInt16LE(offset) ** 2;
  return Math.sqrt(power / 1600);
}

function normalized(text: string) {
  return text.normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "");
}

// Each native frame contains 100 ms of mono PCM16. Capture continues during ASR and playback.
export class VoiceTurns {
  private preRoll: string[] = [];
  private hot = 0;
  private quiet = 0;
  private noise = 90;
  private frames = 0;
  private pending: Turn[] = [];
  private current?: Turn;
  private draining = false;
  private closed = false;
  private serial = 0;
  private playback = "";
  private echoTail = 0;
  private echo = new Map<number, string>();

  constructor(private io: {
    request: (packet: Packet) => Promise<{ id?: string; text?: string }>;
    interrupt: () => void;
    update: (phase: string, preview: string) => void;
    submit: (text: string, serial: number) => Promise<void>;
    fail: (error: unknown) => void;
  }) {}

  close() {
    this.closed = true;
    this.pending = [];
    this.current = undefined;
    this.preRoll = [];
    this.echo.clear();
    this.playback = "";
  }

  mayPlay(serial: number) {
    return !this.closed && !this.current && serial === this.serial;
  }

  speaking(text: string) {
    this.playback = normalized(text);
    this.echoTail = 10;
  }

  push(pcm: string, playing: boolean) {
    if (this.closed) return;
    const energy = level(pcm);
    if (playing) this.echoTail = 6;
    else if (this.echoTail > 0) this.echoTail--;
    const voiced = energy > Math.max(playing ? 950 : 360, this.noise * 3);
    if (!this.current) {
      this.preRoll.push(pcm);
      if (this.preRoll.length > 4) this.preRoll.shift();
      if (!voiced && !playing) this.noise = Math.min(450, this.noise * 0.92 + energy * 0.08);
      this.hot = voiced ? this.hot + 1 : 0;
      if (this.hot < 2) return;
      this.io.interrupt();
      this.io.update("正在听", "");
      this.current = { frames: this.preRoll, serial: ++this.serial, ended: false };
      if (this.echoTail) this.echo.set(this.serial, this.playback);
      this.pending.push(this.current);
      this.frames = this.preRoll.length;
      this.preRoll = [];
      this.quiet = this.hot = 0;
    } else {
      this.current.frames.push(pcm);
      this.frames++;
      this.quiet = voiced ? 0 : this.quiet + 1;
    }
    if (this.pending.length > 3 || this.current.frames.length > 50) throw Error("voice_network_slow");
    if (this.frames >= 590) throw Error("voice_turn_limit");
    if (this.quiet >= 7) {
      this.current.ended = true;
      this.current = undefined;
    }
    if (!this.draining) void this.drain();
  }

  private async drain() {
    this.draining = true;
    try {
      while (!this.closed && this.pending.length) {
        const turn = this.pending[0]!;
        const { id } = await this.io.request({ action: "start" });
        if (!id) throw Error("voice_stream_closed");
        let sequence = 0;
        const active = new Set<Promise<void>>();
        let latest = -1;
        while (!this.closed) {
          if (!turn.frames.length) {
            await new Promise(resolve => setTimeout(resolve, 25));
            continue;
          }
          const pcm = turn.frames.shift()!;
          const index = sequence++;
          const final = turn.ended && !turn.frames.length;
          if (final) {
            await Promise.all(active);
            if (this.closed) return;
            let text = "";
            try {
              const result = await this.io.request({ action: "finish", id, sequence: index, pcm });
              text = result.text?.trim() ?? "";
            } catch (error) {
              if (!(error instanceof Error && error.message === "voice_no_speech")) throw error;
            }
            if (this.closed) return;
            const body = normalized(text);
            const echo = this.echo.get(turn.serial)?.includes(body);
            this.echo.delete(turn.serial);
            if (body && !echo) {
              if (this.mayPlay(turn.serial)) this.io.update("正在发送", text);
              await this.io.submit(text, turn.serial);
            }
            if (this.mayPlay(turn.serial)) this.io.update("正在听", "");
            this.pending.shift();
            break;
          }
          // Gateway processes requests in order. Pipeline frames to tolerate mobile RTT.
          const request = this.io.request({ action: "audio", id, sequence: index, pcm }).then(result => {
            if (!this.closed && index > latest && this.serial === turn.serial) {
              latest = index;
              this.io.update("正在听", result.text ?? "");
            }
          }).catch(error => this.fail(error)).finally(() => active.delete(request));
          active.add(request);
          if (active.size >= 8) await Promise.race(active);
        }
      }
    } catch (error) {
      this.fail(error);
    } finally {
      this.draining = false;
    }
  }

  private fail(error: unknown) {
    if (this.closed) return;
    this.close();
    this.io.fail(error);
  }
}

export function voiceReply(roomId: string, originId: string, jobs: any[], messages: any[]) {
  const job = jobs.find(row => row.roomId === roomId && row.originId === originId);
  const results = new Set(job?.results?.map((entry: any) => entry.messageId));
  return messages.find(message => message.roomId === roomId && message.sender?.kind === "agent" &&
    message.messageId && results.has(message.messageId));
}
