import {isDirectoryMember} from './member-directory.js';
import {inlineCardMessageText} from '../protocol/inline-card.js';
import {artifactReplyAttachment,attachmentMessageView,parseAttachmentMessage} from '../protocol/message-attachments.js';
import {findOwnerMessage,originalMessage,ownerPage} from './room-reads.js';
import type {TeamStore} from './team-store.js';
import { Upstreams } from '../adapters/upstream.js';
import { intentHash, validateL0 } from '../protocol/aimp.js';
import {verifyMessageReferences} from './message-references.js';
import { KTeamError, fields, record, text } from '../errors.js';

export const LOCAL_HUMAN = 'human://kteam.local/user.local';
export function agentAddress(id: string): string { return 'agent://kteam.local/' + encodeURIComponent(id); }
function rows(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new KTeamError('upstream_response_invalid', 502);
  return value.map(record);
}
export class CollaborationService {
  constructor(private upstream: Upstreams,private store?:TeamStore) {}
  async assertTargets(roomId:string,snapshot:any,to:string[],mentions:string[]){
    const allowed = new Set([LOCAL_HUMAN, ...rows(snapshot.members).filter(m => m.status === 'active').flatMap(member => {
      const subject = record(member.subject);
      return subject.kind === 'agent' && typeof subject.logicalAgentId === 'string' ? [agentAddress(subject.logicalAgentId)] : [];
    })]);
    if(to.some(id=>!allowed.has(id)))throw new KTeamError('recipient_not_member',403);
    if(mentions.every(id=>allowed.has(id)))return;
    if(['direct','assistant'].includes(this.store?.settings(roomId)?.kind??'')){
      for(const bot of rows((await this.upstream.listBots()).agents)){
        if(this.store&&typeof bot.id==='string'&&isDirectoryMember(this.store,bot)&&this.store.binding(bot.id))allowed.add(agentAddress(bot.id));
      }
    }
    if(mentions.some(id=>!allowed.has(id)))throw new KTeamError('recipient_not_member',403);
  }
  async bots() {
    const result = await this.upstream.listBots();
    return { ok: true, bots: rows(result.agents).map(agent => ({
      id: agent.id, name: agent.name, directoryMember: !!this.store && isDirectoryMember(this.store,agent), description: agent.description, instructions:agent.instructions,profile:agent.kteamProfile??{revision:0,participation:'auto',workspace:'',followup:false}, status: agent.status,
      runtimeType: agent.runtimeType, runtimeSource: agent.runtimeSource,
      // Existing project harness support is NOT KTeam execution admission.
      kteamExecution: 'not_verified',
    })) };
  }
  async runtimes() {
    const result = await this.upstream.listRuntimes();
    return { ok: true, runtimes: rows(result.runtimes).map(runtime => ({
      type: runtime.type, displayName: runtime.displayName, detected: runtime.detected,
      supportedByProject: runtime.supported, projectCallability: runtime.callability,
      kteamExecution: 'not_verified', reason: 'binding_probe_required',
    })) };
  }
  teams() { return this.upstream.listTeams(); }
  async createTeam(value: unknown) {
    const input = record(value);
    fields(input, ['title','goal','memberAgentIds','requestId']);
    const title = text(input.title, 'title');
    const goal = text(input.goal, 'goal', 8192);
    const requestId = text(input.requestId, 'request_id');
    if (!Array.isArray(input.memberAgentIds) || input.memberAgentIds.length < 1 || input.memberAgentIds.length > 5) throw new KTeamError('invalid_members');
    const ids = input.memberAgentIds.map(id => text(id, 'member'));
    if (new Set(ids).size !== ids.length) throw new KTeamError('duplicate_member');
    await this.upstream.requireReady();
    const agents = rows((await this.upstream.listBots()).agents);
    if (ids.some(id => !agents.some(agent => agent.id === id && !agent.archivedAt))) throw new KTeamError('agent_not_found', 404);
    return this.upstream.createTeam({ title, description: goal, memberAgentIds: ids, clientRequestKey: 'kteam:' + requestId });
  }
  async send(value: unknown,beforeSend?:(envelope:ReturnType<typeof validateL0>)=>void,assertSnapshot?:(snapshot:any)=>Promise<unknown>|unknown) {
    const envelope = validateL0(value);
    if (envelope.from !== LOCAL_HUMAN) throw new KTeamError('sender_identity_mismatch', 403);
    await this.upstream.requireReady();
    const body=String(envelope.body??'');
    await verifyMessageReferences(this.upstream,envelope.room_id,parseAttachmentMessage(body)?.text??body);
    const team = await this.upstream.membership(envelope.room_id);
    await assertSnapshot?.(team);
    await this.assertTargets(envelope.room_id,team,envelope.to,envelope.mentions);
    let replyToMessageId: unknown;
    if (envelope.reply_to) {
      let target=await originalMessage(this.upstream,envelope.room_id,String(envelope.reply_to));
      if(!target)target=await findOwnerMessage(this.upstream,envelope.room_id,message=>message.sourceRef?.kind==='aimp_l0'&&message.sourceRef.envelope?.id===envelope.reply_to);
      if (!target) throw new KTeamError('reply_message_not_found', 404);
      replyToMessageId = target.messageId;
    }
    const digest = intentHash(envelope);
    beforeSend?.(envelope);
    const result = await this.upstream.sendMessage(envelope.room_id, {
      expectedRoomRevision:record(team.room).revision,kind: 'text', text: envelope.body, threadId: envelope.thread_id,
      ...(replyToMessageId ? { replyToMessageId } : {}),
      contextScope: { kind: 'room_only' },
      // L0 is conversation only. No wake, assignment, execution, approval or inferred commitment.
      responsePolicy: 'none', mentions: [], idempotencyKey: 'aimp:' + envelope.id,
      sourceRef: { kind: 'aimp_l0', envelope, intentHash: digest },
    });
    const message = record(result.message);
    const ref = record(message.sourceRef);
    // ts/locale are outside the intent hash. A retry returns the stored original envelope.
    if (ref.intentHash !== digest) throw new KTeamError('aimp_id_conflict', 409);
    return { ok: true, reused: result.reused === true, messageId: message.messageId,
      roomSequence: message.roomSequence, envelope: ref.envelope, effect: 'conversation_only' };
  }
  async messages(roomId: string, after: number, limit: number,before?:number,tail=false) {
    const page=await visibleRoomPage(this.upstream,roomId,after,limit,before,tail);
    return {...page,messages:page.messages.map(projectMessage)};
  }
}

export async function visibleRoomPage(upstream:Upstreams,roomId:string,after:number,limit:number,before?:number,tail=false){
 const result=await ownerPage(upstream,roomId,{after,limit,before,tail});
 const raw=rows(result.messages);
 return {...result,hasMoreBefore:result.hasMoreBefore===true,nextSequence:Math.max(after,...raw.map(message=>Number(message.roomSequence)||0)),
  previousSequence:raw[0]?Number(raw[0].roomSequence):undefined,messages:raw.filter(message=>(message.sourceRef as any)?.kind!=='aimp_event')};
}

export function projectMessage(message:Record<string,unknown>){
  const introduction = message.sourceRef as {kind?:string;suggestions?:unknown} | undefined;
  const suggestions = introduction?.kind==='bot_introduction' && message.roomSequence===1
    && (message.sender as {kind?:string})?.kind==='agent' && Array.isArray(introduction.suggestions)
    ? introduction.suggestions.filter((item):item is string=>typeof item==='string'&&item.length<=120).slice(0,4) : undefined;
  const artifact=artifactReplyAttachment(message);
  const attachment=artifact??attachmentMessageView(message);
  // The group only needs the opaque key already used by its own work record.
  // Source room, private message and upstream task identities stay on the host.
  const relay=message.sourceRef as {kind?:string;relayId?:string;recipientLogicalAgentId?:string}|undefined;
  const groupRelay=(message.sender as {kind?:string})?.kind==='agent'&&relay?.kind==='assistant_relay'&&
    !relay.recipientLogicalAgentId&&typeof relay.relayId==='string'&&/^master-relay:[a-f0-9]{64}$/.test(relay.relayId);
  return {
      messageId: message.messageId, roomId: message.roomId, threadId: message.threadId,
      sender: message.sender,
      text: (message.sender as {kind?:string}|undefined)?.kind==='agent'&&typeof message.text==='string'?inlineCardMessageText(message.text):message.text,
      replyToMessageId:message.replyToMessageId, roomSequence: message.roomSequence, createdAt: message.createdAt,
      ...(groupRelay?{sourceRef:{kind:'assistant_relay',relayId:relay.relayId,verifiedExecution:false}}:{}),
      ...(attachment?{attachmentView:true}:{}),
      ...(suggestions?{introductionSuggestions:suggestions}:{}),
      ...(artifact?{artifactReplyMessageId:record(message.sourceRef).artifactReplyMessageId}:{}),
      ...(message.sourceRef && record(message.sourceRef).kind === 'aimp_l0'
        ? { envelope: record(message.sourceRef).envelope } : { protocol: 'legacy_display_only' }),
      ...(message.sourceRef&&record(message.sourceRef).kind==='external_agent_reply'?{externalSource:{driver:record(message.sourceRef).driver,verifiedExecution:false}}:{}),
      ...(message.sourceRef&&record(message.sourceRef).kind==='aimp_reply'&&!record(message.sourceRef).artifactFileId?{workRef:record(message.sourceRef).taskRef}:{}),
      ...(message.sourceRef&&record(message.sourceRef).kind==='bot_private_message'?{sourceRef:{kind:'bot_private_message',originRoomId:record(message.sourceRef).originRoomId,originMessageId:record(message.sourceRef).originMessageId,purpose:record(message.sourceRef).purpose,verifiedExecution:false}}:{}),
  };
}
