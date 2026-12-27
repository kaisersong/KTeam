import { randomUUID } from "node:crypto";
import { fields, KTeamError, record, text } from "../errors.js";
import { integrationRevision, readIntegrations } from "../service/integration-settings.js";
import { VoiceStream } from "../service/voice-stream.js";
import { volcHeaders } from "../service/voice.js";

// Lives on one authenticated socket. Neither PCM nor ASR previews enter the operation ledger.
export class MobileVoice {
  private session?: { id: string; roomId: string; revision: string; stream: VoiceStream };
  private closed = false;

  close() {
    this.closed = true;
    this.session?.stream.close();
    this.session = undefined;
  }

  async handle(value: unknown, authorize: (roomId: string) => Promise<void>) {
    const input = record(value);
    const expired = () => new KTeamError("voice_stream_closed", 409);
    if (this.closed) throw expired();
    if (input.action === "prepare") {
      fields(input, ["action", "roomId"]);
      const roomId = text(input.roomId, "room_id");
      await authorize(roomId);
      const revision = await integrationRevision();
      const { voice } = await readIntegrations("voice");
      const profile = voice.profiles[voice.defaultProfileId];
      if (!voice.asrEnabled || profile?.provider !== "volcengine" || !/^wss?:/.test(profile.baseUrl))
        throw new KTeamError("voice_asr_unconfigured");
      volcHeaders(profile);
      if (this.closed) throw expired();
      this.session?.stream.close();
      this.session = { id: randomUUID(), revision, roomId, stream: new VoiceStream() };
      return { session: this.session.id };
    }
    const session = this.session;
    const { session: id, ...packet } = input;
    if (!session || id !== session.id) throw expired();
    if (packet.action === "stop") {
      fields(packet, ["action"]);
      session.stream.close();
      this.session = undefined;
      return { ok: true };
    }
    if (packet.action === "start" || packet.action === "finish") {
      await authorize(session.roomId);
      if (session !== this.session) throw expired();
    }
    if (packet.action === "start") {
      fields(packet, ["action"]);
      return session.stream.handle({ action: "start", expectedRevision: session.revision });
    }
    const result = await session.stream.handle(packet);
    if (session !== this.session) throw expired();
    if (packet.action === "finish" && session.revision !== await integrationRevision())
      throw new KTeamError("integration_changed", 409);
    return result;
  }
}
