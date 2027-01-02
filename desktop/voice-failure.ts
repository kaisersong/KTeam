import type {VoicePacket} from '../src/protocol/assist-voice.js';

// Recognition errors occupy a separate range from planner failures.
// Hundreds identify the packet stage. The remainder is an allowlisted
// cause, or zero. Never copy an error, packet, transcript or session ID.
const stages={start:1,audio:2,finish:3,transcribe:4,cancel:5} as const;
const causes=new Map<string,number>([
 ['voice_request_timeout',1],['voice_transcription_failed',2],['voice_no_speech',3],
 ['voice_auth_failed',4],['voice_quota_exceeded',5],['voice_stream_closed',6],
 ['voice_audio_invalid',7],['assist_permission',8],['assist_no_window',9],
 ['assist_changed',10],['assist_expired',11],['integration_changed',12],['assist_capture_sensitive',13],
]);
export function voiceFailureKind(stage:VoicePacket['action'],error:unknown){
 return stages[stage]*100+(error instanceof Error?causes.get(error.message)??0:0);
}
