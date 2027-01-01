import { MobileVoice } from "./voice.js";
import {previewMessageReference} from '../service/message-references.js';
import { randomUUID, createHash } from "node:crypto";
import { hostname } from "node:os";
import { KTeamError, record, fields, text } from "../errors.js";
import type { TeamStore } from "../service/team-store.js";
import type { MobileDevices, MobilePrincipal } from "./devices.js";
import { generatedFilePreview } from "../runtime/generated-files.js";
import { generatedFileRecords } from "../runtime/generated-file-receipts.js";
import { isMobileWrite } from "../protocol/mobile-write-entry.js";
import { MAX_CHAT_TEXT } from "../protocol/message-limits.js";
import { Plugins } from "../service/plugins.js";
import { modelCatalog } from "../runtime/native.js";
import { BotCapabilities } from "../service/bot-capabilities.js";
import { mobileApprovalOperationId } from "../protocol/mobile-approval-operation.js";
import { inboxChangeItems, projectInbox } from "../service/inbox.js";
import { isDirectoryMember } from "../service/member-directory.js";
import { mobileMilestones } from "../protocol/activity-records.js";
import {workInterruption} from "../protocol/work-recovery-view.js";
import {acceptDelivery,mobileReviewEventId} from "../service/task-review.js";
import { messageReactions,roomMessageMarks,type RoomDetails } from "../protocol/mobile-room-details.js";
import { routineExecutionMode } from "../protocol/routine-execution.js";
import type { MobileRoomWindow } from "../protocol/mobile-room-window.js";
import { mobileOverviewSections, type MobileOverview } from "../protocol/mobile-sync.js";
import { assertPublishedAttention, publishedDailyReply, setAssistantDailyAttention } from "../service/assistant-daily-card-receipts.js";
import { dailyReplyReceipt } from "../service/assistant-daily-replies.js";
import { operationHash } from "../service/operation-receipts.js";

const dailyCardWrites = new Set(["dailyWork.cardReply", "dailyWork.cardAttention", "dailyWork.cardAddress"]);
const dailyWorkWrites=new Set(["dailyWork.watch","dailyWork.preset","dailyWork.confirm","dailyWork.refresh","dailyWork.snooze","dailyWork.replyDraft", ...dailyCardWrites]);
const scopedWorkWrites=new Set(["artifacts.peerReview","artifacts.reviewDecision","routines.save","routines.trial","routines.pause","routines.remove","work.recover","rooms.organize","messages.organize","notes.save","tasks.review"]);
const requestIdFor = (id: string) => createHash("sha256").update(id).digest("hex");

export class MobileFacade {
  private voices = new WeakMap<MobilePrincipal, MobileVoice>();
  disconnect(p: MobilePrincipal) {
    this.voices.get(p)?.close();
    this.voices.delete(p);
  }
  private inboxSequence = 0;
  // A gateway authenticates a fresh principal object for each socket, even on the same device.
  private windows = new WeakMap<MobilePrincipal, MobileRoomWindow>();
  constructor(
    private deps: any,
    private store: TeamStore,
    private devices: MobileDevices,
  ) {}
  private assert(p: MobilePrincipal, approve = false) {
    if (p.kind !== "device") throw new KTeamError("mobile_pair_required", 403);
    this.devices.assert(p, approve);
  }
  async call(p: MobilePrincipal, method: string, value: unknown) {
    this.assert(p, method === "approvals.decide");
    if(method==="tasks.review")this.assertReviewer(p);
    const input = record(value ?? {});
    if (method === "voice.stream") {
      let voice = this.voices.get(p);
      if (!voice) {
        voice = new MobileVoice();
        this.voices.set(p, voice);
      }
      try {
        const result = await voice.handle(input, async roomId => {
          await this.deps.conversations.owner(roomId);
          this.assert(p);
        });
        this.assert(p);
        return result;
      } catch (error) {
        if (error instanceof KTeamError) throw error;
        throw new KTeamError("voice_transcription_failed", 502);
      }
    }
    if (!isMobileWrite(method)) {
      const result = await this.read(p, method, input);
      this.assert(p);
      return result;
    }
    const operationId = text(input.operationId, "operation_id");
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(operationId))
      throw new KTeamError("mobile_operation_invalid");
    const payload = { ...input };
    delete payload.operationId;
    if(method==="tasks.review"){
      fields(payload,["roomId","taskRef","expectedRevision","expectedHead","expectedHash"]);
      text(payload.roomId,"room_id");
      text(payload.taskRef,"task_ref");
      text(payload.expectedHead,"head_id");
      text(payload.expectedHash,"head_hash");
      if(!Number.isSafeInteger(payload.expectedRevision)||Number(payload.expectedRevision)<1)
        throw new KTeamError("review_delivery_changed",409);
    }
    if (method === "approvals.decide") {
      if (!["allow_once", "allow_window", "deny"].includes(String(payload.decision)))
        throw new KTeamError("mobile_approval_scope_forbidden", 403);
      const approvalId = text(payload.id, "approval_id");
      if (!approvalId.startsWith("tool-approval:") || operationId !== mobileApprovalOperationId(approvalId))
        throw new KTeamError("mobile_operation_invalid");
      const approval = this.store.operation(approvalId);
      if (!approval || approval.hash !== payload.expectedHash)
        throw new KTeamError("tool_approval_changed", 409);
      await this.approvalScope(p, approval);
    }
    if (method.startsWith("dailyWork.")) {
      await this.dailyScope(p, payload.roomId);
      if (!dailyWorkWrites.has(method)) throw new KTeamError("daily_source_unavailable", 409);
    }
    const id = "mobile-operation:" + p.id + ":" + operationId,
      legacyDigest = () => requestIdFor(JSON.stringify({ method, input: payload })),
      digest = dailyCardWrites.has(method) ? operationHash({method, input:payload}) : legacyDigest(),
      prior = this.store.operation(id);
    if (prior) {
      if (prior.digest !== digest && prior.digest !== legacyDigest())
        throw new KTeamError("mobile_operation_conflict", 409);
      if(prior.method==="tasks.review"&&["unknown","executing"].includes(prior.status)){
        const recovered=await this.reviewReceipt(p,prior);
        if(recovered.status==="completed")return recovered.result;
      }
      if (prior.method === "members.create" || prior.method === "groups.create") {
        const creation = await this.creationReceipt(p, prior);
        if (creation.status === "completed") return creation.result;
      }
      if (prior.status === "completed") {
        if (prior.method === "approvals.decide") return (await this.approvalReceipt(p, prior))?.result ?? prior.result;
        if(scopedWorkWrites.has(prior.method))await this.deps.conversations.owner(text(prior.roomId,"room_id"));
        if(dailyWorkWrites.has(prior.method))return this.dailyReceipt(p,prior);
        this.assert(p);
        return prior.result;
      }
      if (prior.status === "rejected") throw new KTeamError(prior.code, 409);
      throw new KTeamError("mobile_operation_unknown", 409);
    }
    if (method === "approvals.decide" && this.store.operation(String(payload.id))?.status !== "pending")
      throw new KTeamError("tool_approval_changed", 409);
    this.store.saveOperation(
      {
        id,
        deviceId: p.id,
        method,
        digest,
        ...(["messages.send", "attachments.send"].includes(method)
          ? { roomId: payload.roomId, messageId: payload.id }
          : scopedWorkWrites.has(method)||dailyWorkWrites.has(method)?{roomId:payload.roomId}:{}),
        ...(method==="dailyWork.replyDraft"?{sourceItemId:payload.id}:{}),
        ...(method==="tasks.review"?{taskRef:payload.taskRef,reviewRevision:payload.expectedRevision}:{}),
        ...(dailyCardWrites.has(method) ? { sourceItemId: payload.itemId, sourceMessageId: payload.messageId } : {}),
        ...(method === "approvals.decide"
          ? {
              approvalId: payload.id,
              decision: payload.decision,
              expectedHash: payload.expectedHash,
            }
          : {}),
        status: "executing",
        createdAt: Date.now(),
      },
      0,
    );
    try {
      const requestId=requestIdFor(id);
      const replyKey = method === "dailyWork.cardReply" ? publishedDailyReply(
        this.store, this.deps.automation.assistant.identity(),
        {messageId:text(payload.messageId,"message_id"), itemId:text(payload.itemId,"item_id")},
      ).reply.key : undefined;
      const result = await this.write(p, method, payload, requestId),
        current = this.store.operation(id);
      const receipt=method==="dailyWork.confirm"?{appliedRevision:result.appliedRevision}
        :method==="dailyWork.watch"||method==="dailyWork.preset"||method==="dailyWork.refresh"||method==="dailyWork.snooze"?{ok:true}:result;
      this.store.saveOperation(
        { ...current, status: "completed", result:receipt, ...(replyKey ? {replyKey} : {}) },
        current.revision,
      );
      return result;
    } catch (error) {
      const current = this.store.operation(id);
      const rejected =
        error instanceof KTeamError &&
        error.status < 500 &&
        !/unknown/.test(error.code);
      this.store.saveOperation(
        {
          ...current,
          status: rejected ? "rejected" : "unknown",
          code:
            error instanceof KTeamError
              ? error.code
              : "mobile_operation_unknown",
        },
        current.revision,
      );
      throw error;
    }
  }
  private assertReviewer(p:MobilePrincipal) {
    if(!this.devices.canReviewTasks(p))throw new KTeamError("mobile_review_not_granted",403);
  }
  // A desktop or another device may have accepted the same task. Only a
  // sequenced review using this phone's exact operation ID closes its receipt.
  private async reviewReceipt(p:MobilePrincipal,op:any){
    this.assertReviewer(p);
    if(!["executing","unknown"].includes(op.status))return op;
    const {roomId,taskRef}=op;
    await this.deps.conversations.owner(roomId);
    const {tasks}=await this.deps.upstream.aimp(roomId,"tasks");
    const task=tasks.find((row:any)=>row.taskRef===taskRef);
    await this.deps.conversations.owner(roomId);
    this.assertReviewer(p);
    const current=this.store.operation(op.id);
    if(current?.revision!==op.revision)return current??op;
    if(task?.state!=="accepted"||task.headId!==mobileReviewEventId(requestIdFor(op.id))||
      task.revision!==op.reviewRevision+1)return current;
    const {code:_code,...entry}=current;
    return this.store.saveOperation({...entry,status:"completed",result:{
      ok:true,taskRef,revision:task.revision,state:"accepted",reconciled:true,
    }},op.revision);
  }
  // Desktop can finish the original creation after mobile loses its reply. Only read
  // that exact coordinator receipt. A matching member name is never proof of success.
  private async creationReceipt(p: MobilePrincipal, op: any) {
    if (op.status === "rejected") return op;
    const group = op.method === "groups.create";
    const creation = this.store.operation((group ? "manual-group:" : "manual-member:") + requestIdFor(op.id));
    const receipt = op.status === "completed" ? op.result :
      creation?.status === "complete" ? creation.receipt : undefined;
    const roomId = group ? receipt?.room?.roomId : receipt?.roomId;
    if (!roomId || (!group && !receipt.bot?.id)) return op;
    await this.deps.conversations.owner(roomId);
    await this.deps.coordinator.guardConversation(roomId);
    this.assert(p);
    const current = this.store.operation(op.id);
    if (current?.revision !== op.revision || !["unknown", "executing"].includes(op.status)) return current ?? op;
    const { code: _code, ...record } = op;
    return this.store.saveOperation({
      ...record, status: "completed", result: group ? {
        ok: true, reconciled: true, room: {roomId, title: receipt.room.title},
      } : {
        ok: true, reconciled: true, roomId: receipt.roomId,
        bot: { id: receipt.bot.id, name: receipt.bot.name },
        ...(receipt.presetId ? {presetId: receipt.presetId} : {}),
      },
    }, op.revision);
  }
  private groupCandidates(agents: any[]) {
    const assistant = this.deps.automation.assistant.identity()?.botId;
    return agents.flatMap(agent => {
      if (agent.id === assistant || !isDirectoryMember(this.store, agent)) return [];
      const binding = this.store.binding(agent.id);
      return binding ? [{id: agent.id as string, name: agent.name as string, revision: binding.revision}] : [];
    });
  }
  private async approvalScope(p: MobilePrincipal, approval: { roomId: string; displayRoomId?: string }) {
    await this.deps.conversations.scope(approval.roomId);
    if (approval.displayRoomId && approval.displayRoomId !== approval.roomId)
      await this.deps.conversations.scope(approval.displayRoomId);
    this.assert(p, true);
  }
  private async approvalReceipt(p: MobilePrincipal, operation: any) {
    const original = this.store.operation(operation.approvalId);
    if (!original || original.hash !== operation.expectedHash)
      throw new KTeamError("tool_approval_changed", 409);
    await this.approvalScope(p, original);
    const approval = this.store.operation(operation.approvalId);
    if (approval?.hash !== operation.expectedHash) return undefined;
    const decision = approval.decision;
    if (!Number.isFinite(approval.decidedAt) ||
      !["allow_once", "allow_window", "allow_application", "allow_file", "allow_always", "allow_directory", "allow_directory_routine", "deny"].includes(decision)) {
      if (approval.status === "cancelled" || (approval.status === "pending" && approval.expiresAt <= Date.now()))
        return {ok:true,status:"rejected",code:"tool_approval_expired",result:undefined};
      return undefined;
    }
    return {
      ok: true,
      status: "completed",
      result: {
        ok: true,
        status: decision === "deny" ? "denied" : "allowed",
        decision,
        matchesRequest: decision === operation.decision,
      },
    };
  }
  private async dailyScope(p:MobilePrincipal,room:unknown){
    const d=this.deps;
    const daily=d.automation.dailyWork as import("../service/assistant-daily.js").AssistantDaily|undefined;
    if(!daily||d.automation.assistant.identity()?.roomId!==text(room,"room_id"))throw new KTeamError("assistant_scope_required",403);
    await d.automation.assistant.verifyDailyScope();
    this.assert(p);
    return daily;
  }
  private async dailyReceipt(p:MobilePrincipal,op:any){
    const daily=await this.dailyScope(p,op.roomId);
    if(op.method==="dailyWork.watch")return daily.watches.view(()=>this.assert(p));
    if(op.method==="dailyWork.preset")return daily.planView();
    if(op.method==="dailyWork.confirm")return {...daily.planView(),appliedRevision:op.result.appliedRevision};
    if(op.method==="dailyWork.replyDraft"){
      await daily.assertItemVisible({id:op.sourceItemId});
      this.assert(p);
      return op.result;
    }
    if (dailyCardWrites.has(op.method)) {
      const identity = this.deps.automation.assistant.identity();
      if (op.method === "dailyWork.cardAttention") {
        assertPublishedAttention(this.store, identity, op.sourceMessageId, op.sourceItemId);
      } else {
        const { reply } = publishedDailyReply(this.store, identity, {
          messageId: op.sourceMessageId, itemId: op.sourceItemId,
        });
        // A concurrent desktop send can finish after this phone's first read.
        if (op.method === "dailyWork.cardReply" && op.replyKey) {
          if (op.replyKey !== reply.key) throw new KTeamError("daily_reply_changed", 409);
          return dailyReplyReceipt(this.store, identity.roomId, reply) ?? op.result;
        }
      }
      return op.result;
    }
    const result=await daily.view();
    this.assert(p);
    return result;
  }
  private inboxSnapshot(snapshot: any) {
    return { ...snapshot, attentionCursor: { epoch: this.deps.epoch, sequence: ++this.inboxSequence } };
  }
  private async read(p: MobilePrincipal, method: string, i: any): Promise<any> {
    const d = this.deps;
    switch (method) {
      case "hello":
        fields(i, []);
        return {
          ok: true,
          protocol: 1,
          installationId: this.devices.installationId,
          computerName: hostname(),
          hostEpoch: d.epoch,
          capabilities: [
            "messages",
            "voice_stream",
            "attachments",
            "mentions",
            "artifacts",
            "artifact_review_read",
            "conversation_work_details",
            "artifact_review_write",
            "routine_management",
            ...(d.automation.dailyWork?["assistant_daily_work","assistant_watch"]:[]),
            "declarative_plugins",
            "member_creation",
            "group_creation",
            "conversation_search",
            "room_details",
            "inbox",
            "approval_once",
            "single_chat_skills",
          ],
        };
      case "overview.read": {
        fields(i, ["versions", "sections"]);
        const versions = record(i.versions ?? {});
        fields(versions, [...mobileOverviewSections]);
        if (Object.values(versions).some(version => typeof version !== "string" || !/^[a-f0-9]{64}$/.test(version)))
          throw new KTeamError("mobile_overview_invalid");
        const sections = i.sections ?? mobileOverviewSections;
        if (!Array.isArray(sections) || !sections.length || sections.length > mobileOverviewSections.length ||
            sections.some(section => !mobileOverviewSections.some(name => name === section)))
          throw new KTeamError("mobile_overview_invalid");
        const result: MobileOverview = {};
        for (const section of mobileOverviewSections) {
          if (!sections.includes(section)) continue;
          const value = section === "rooms" ? (await this.read(p, "rooms.list", {})).rooms
            : section === "bots" ? (await this.read(p, "bots.list", {})).bots
            : projectInbox(d.inboxState, d.inboxSource());
          const version = createHash("sha256").update(JSON.stringify([d.epoch, value])).digest("hex");
          if (versions[section] === version) continue;
          result[section] = { version, value: section === "inbox" ? this.inboxSnapshot(value) : value };
        }
        return { sections: result };
      }
      case "rooms.list": {
        fields(i, []);
        const result = await d.collaboration.teams();
        const rooms = (result.rooms ?? []).filter(
          (r: any) =>
            r.status === "active" &&
            this.store.settings(r.roomId) &&
            this.store.settings(r.roomId)?.kind !== "peer",
        );
        return {
          ok: true,
          rooms: await d.sidebar.decorate(
            rooms.map((r: any) => ({
              ...r,
              kind: this.store.settings(r.roomId)?.kind ?? "group",
            })),
          ),
        };
      }
      case "dailyWork.plan":
      case "dailyWork.watches":
      case "dailyWork.today":
      case "dailyWork.sources":
      case "dailyWork.news":
      case "dailyWork.original": {
        const {roomId,...input}=i;
        const daily=await this.dailyScope(p,roomId);
        if(method==="dailyWork.sources"){
          fields(input,["yzj"]);
          if(typeof input.yzj!=="boolean")throw new KTeamError("daily_invalid_input");
          return daily.catalog(input.yzj);
        }
        if(method==="dailyWork.news")return daily.news(input);
        if(method==="dailyWork.original")return daily.original(input);
        fields(input,[]);
        if(method==="dailyWork.watches")return daily.watches.view(()=>this.assert(p));
        return method==="dailyWork.plan"?daily.clientPlan():daily.view();
      }
      case "dailyWork.cardOriginal": {
        const { roomId, ...input } = i;
        const daily = await this.dailyScope(p, roomId);
        return daily.cardOriginal(input, d.automation.assistant.identity());
      }
      case "bots.list": {
        fields(i, []);
        const result = await d.collaboration.bots();
        return {
          ok: true,
          bots: result.bots.map((b: any) => ({
            id: b.id,
            name: b.name,
            canContact: b.directoryMember && !!this.store.binding(b.id),
            isAssistant: d.automation.assistant.identity()?.botId === b.id,
          })),
        };
      }
      case "messages.reference":
        return previewMessageReference(d.upstream,i);
      case "messages.page":
        return d.conversationUpdates.history(i);
      case "messages.search":
        return d.conversationUpdates.search(i);
      case "conversations.updates": {
        let input = i;
        if (i.windowRef !== undefined) {
          fields(i, ["roomId", "windowRef"]);
          const previous = this.windows.get(p);
          if (!previous || previous.roomId !== i.roomId || previous.windowRef !== i.windowRef)
            throw new KTeamError("mobile_window_expired", 409);
          const { roomId, cursor, messageIds, dailyCardIds } = previous;
          input = { roomId, cursor, messageIds, dailyCardIds };
        }
        // Always revalidate membership, cursor and receipts. No response data is cached.
        const update = await d.conversationUpdates.read(input);
        const { roomId, messageIds, dailyCardIds } = input;
        if (!messageIds || messageIds.length > 100 || dailyCardIds?.length > 100) return update;
        const windowRef = randomUUID();
        this.windows.set(p, { roomId, cursor: update.cursor, messageIds, dailyCardIds, windowRef });
        if (i.windowRef === undefined) return { ...update, windowRef };
        // The caller has the signed cursor bound to this exact reference.
        const unchanged = !update.reset && update.cursor === input.cursor;
        return { ...update, windowRef, previousCursor: undefined,
          cursor: unchanged ? undefined : update.cursor, cursorUnchanged: unchanged || undefined };
      }
      case "peerExchanges.list":
      case "peerExchanges.messages": {
        const roomId = text(i.roomId, "room_id");
        await d.conversations.scope(roomId);
        if (this.store.settings(roomId)?.kind === "peer") throw new KTeamError("peer_exchange_forbidden", 403);
        if (method === "peerExchanges.list") {
          fields(i, ["roomId", "originIds"]);
          return d.peerExchanges.list(roomId, { originIds: i.originIds });
        }
        fields(i, ["roomId", "exchangeId"]);
        const result = await d.peerExchanges.messages(roomId, text(i.exchangeId, "exchange_id"));
        return { exchange: result.exchange, messages: result.messages.map(({ messageId, sender, text, createdAt }: any) =>
          ({ messageId, sender, text, createdAt })) };
      }
      case "inbox.read": {
        fields(i, []);
        return this.inboxSnapshot(projectInbox(d.inboxState, d.inboxSource()));
      }
      case "statusBoard.view":
      case "statusBoard.refresh":
        fields(i, []);
        return {ok:true,neverRan:true};
      case "notes.history": {
        fields(i,["roomId"]);
        const roomId=text(i.roomId,"room_id");
        if(this.store.settings(roomId)?.kind==="peer")throw new KTeamError("peer_exchange_forbidden",403);
        const {history}=await d.conversations.data(roomId);
        await d.conversations.scope(roomId);
        return {roomId,versions:(history??[]).slice(0,30).map(({revision,text,updatedAt}:any)=>({revision,text,updatedAt}))};
      }
      case "rooms.details": {
        fields(i,["roomId"]);
        const roomId=text(i.roomId,"room_id");
        if(this.store.settings(roomId)?.kind==="peer")throw new KTeamError("peer_exchange_forbidden",403);
        const {shared,messageState,library}=await d.conversations.data(roomId);
        const scope=await d.conversations.scope(roomId);
        return {
          roomId, notes:{revision:shared.revision,text:shared.text,sourceMessageIds:shared.sourceMessageIds??[],updatedAt:shared.updatedAt},
          messageState:roomMessageMarks(messageState),
          memberIds:scope.members.filter((m:any)=>m.status==="active"&&m.subject.kind==="agent").map((m:any)=>m.subject.logicalAgentId),
          library:(library??[]).map((f:any)=>({name:f.name,bytes:f.bytes})),
        } satisfies RoomDetails;
      }
      case "group.members": {
        fields(i, ["roomId"]);
        const roomId = text(i.roomId, "room_id");
        await d.conversations.scope(roomId);
        const result = await d.upstream.membership(roomId);
        return {
          ok: true,
          members: result.members
            .filter((m: any) => m.status === "active")
            .map((m: any) => ({ subject: m.subject })),
        };
      }
      case "artifacts.list": {
        fields(i, ["roomId", "cursor"]);
        await d.conversations.scope(text(i.roomId, "room_id"));
        const r = generatedFileRecords(this.store, i.roomId, i.cursor);
        await d.conversations.scope(i.roomId);
        return r;
      }
      case "work.list": {
        fields(i, ["roomId","before"]);
        const result=await d.conversationUpdates.records(i);
        return {ok:true,nextBefore:result.nextBefore,jobs:result.jobs
          .map(({id,originId,createdAt,state,continued,approvalExpired,groupPlanAvailable,workEvidenceAvailable,peerReviewVersion}:any)=>
            ({id,originId,createdAt,state,continued,approvalExpired,groupPlanAvailable,workEvidenceAvailable,peerReviewVersion}))};
      }
      case "work.stageEvidence":
        return d.conversationUpdates.stageEvidence(i);
      case "work.detail": {
        fields(i, ["roomId","jobId"]);
        const roomId=text(i.roomId,"room_id");
        const {job,viewRevision}=await d.conversationUpdates.detail({roomId,jobId:text(i.jobId,"job_id"),part:"summary"});
        return {ok:true,viewRevision,work:{
          originId:job.originId,state:job.state,createdAt:job.createdAt,finishedAt:job.finishedAt,
          interruption:workInterruption(job.reason),continued:job.continued,expiredApproval:job.expiredApproval,
          activity:mobileMilestones(job),resultMessageIds:(job.results??[])
            .flatMap((result:any)=>typeof result.messageId==="string"?[result.messageId]:[]),
          groupPlan:job.groupPlan,workEvidence:job.workEvidence,workEvidenceLimited:job.workEvidenceLimited,
          peerReviewVersion:job.peerReviewVersion,peerReviewStale:job.peerReviewStale,
          diagnostic:job.diagnostic,dispatchEvidence:job.dispatchEvidence,
        }};
      }
      case "routines.list": {
        fields(i, ["roomId"]);
        const roomId=text(i.roomId,"room_id");
        const [routines,catalog,scope]=await Promise.all([
          d.automation.routines.list(roomId),d.collaboration.bots(),d.conversations.scope(roomId),
        ]);
        const ids=new Set(scope.members.filter((member:any)=>member.status==="active"&&member.subject.kind==="agent").map((member:any)=>member.subject.logicalAgentId));
        const candidates=catalog.bots.flatMap(({id,name}:any)=>{
          const executionMode=ids.has(id)&&routineExecutionMode(this.store.binding(id));
          return executionMode?[{id,name,executionMode}]:[];
        });
        await d.conversations.scope(roomId);
        return {...routines,candidates};
      }
      case "messages.get": {
        fields(i, ["roomId","messageId"]);
        return d.conversations.message(text(i.roomId,"room_id"),text(i.messageId,"message_id"));
      }
      case "plugins.list":
        fields(i, []);
        return new Plugins(this.store).list();
      case "plugins.commands":
        fields(i, []);
        return new Plugins(this.store).commands();
      case "plugins.draft":
        return new Plugins(this.store).draft(i);
      case "plugins.preview":
        return new Plugins(this.store).preview(i);
      case "groups.candidates": {
        fields(i, []);
        return {ok:true, members:this.groupCandidates((await d.upstream.listBots()).agents)};
      }
      case "members.models": {
        fields(i, []);
        const {models,defaultModelId}=await modelCatalog();
        return {ok:true,models:models.map(({id,label})=>({id,label})),defaultModelId};
      }
      case "artifacts.review": {
        fields(i, ["roomId", "toolCallId"]);
        const roomId = text(i.roomId, "room_id");
        const toolCallId = text(i.toolCallId, "tool_call_id");
        const { name, sha256, baselineSha256, historical, lines, peerReviewers, decision } =
          await d.artifactReview.view(roomId, toolCallId, { reconcile: false });
        return { ok: true, name, sha256, baselineSha256, historical, lines, peerReviewers, decision };
      }
      case "artifacts.preview": {
        fields(i, ["roomId", "toolCallId"]);
        await d.conversations.scope(text(i.roomId, "room_id"));
        const r = generatedFilePreview(
          this.store,
          i.roomId,
          text(i.toolCallId, "tool_call_id"),
          true,
        );
        await d.conversations.scope(i.roomId);
        return r;
      }
      case "attachments.preview":
        return d.composerAttachments.preview(i, true);
      case "attachments.status": {
        // A desktop user can remove or send a staged file. Do not expose
        // the desktop composer, its text or uploads staged by other devices.
        fields(i, ["roomId", "uploadIds"]);
        const roomId = text(i.roomId, "room_id");
        if (!Array.isArray(i.uploadIds) || !i.uploadIds.length || i.uploadIds.length > 4)
          throw new KTeamError("attachment_invalid");
        const ids: string[] = i.uploadIds.map((id:unknown) => this.uploadId(p,id));
        await d.conversations.scope(roomId);
        const states = ids.map(id => {
          const row = this.store.operation("composer-upload:" + id);
          if (!row || row.roomId !== roomId || row.status === "needs_reupload") return "unavailable";
          if (row.status === "cancelled" || row.status === "attached") return row.status;
          return row.status === "staged" && !row.sendId ? "staged" : "busy";
        });
        return {ok:true,states};
      }
      case "connectors.mailStatus": {
        fields(i, ["roomId","botId"]);
        return new BotCapabilities(d.upstream,this.store).mail(
          text(i.botId,"bot_id"),text(i.roomId,"room_id"),()=>d.mailConnectors.capabilityAccounts(),
        );
      }
      case "skills.list": {
        fields(i, ["roomId", "botId"]);
        const result = await new BotCapabilities(d.upstream, this.store).view(
          text(i.botId, "bot_id"),
          text(i.roomId, "room_id"),
        );
        return result;
      }
      case "operations.get": {
        fields(i, ["operationId"]);
        let op = this.store.operation(
          "mobile-operation:" +
            p.id +
            ":" +
            text(i.operationId, "operation_id"),
        );
        if (op?.method === "members.create" || op?.method === "groups.create") op = await this.creationReceipt(p,op);
        if (op?.method === "tasks.review") op = await this.reviewReceipt(p,op);
        if (op?.method === "approvals.decide") {
          this.assert(p, true);
          const receipt = await this.approvalReceipt(p, op);
          if (receipt) return receipt;
        }
        if (
          op &&
          ["executing", "unknown"].includes(op.status) &&
          op.roomId &&
          op.messageId
        ) {
          await d.conversations.scope(op.roomId);
          if (op.method === "attachments.send")
            await d.composerAttachments.view(op.roomId);
          else await d.automation.reconcileSubmissions(op.roomId);
          const original = this.store.submission(op.messageId);
          if (
            original?.state === "sent" &&
            original.roomId === op.roomId &&
            original.originId
          ) {
            const current = this.store.operation(op.id);
            op = this.store.saveOperation(
              {
                ...current,
                status: "completed",
                result: {
                  ok: true,
                  messageId: original.originId,
                  reconciled: true,
                },
              },
              current.revision,
            );
          }
        }
        if(op?.status==="completed"&&scopedWorkWrites.has(op.method))await d.conversations.owner(text(op.roomId,"room_id"));
        const result=op?.status==="completed"?(dailyWorkWrites.has(op.method)?await this.dailyReceipt(p,op):op.result):undefined;
        return op
          ? {
              ok: true,
              status: op.status,
              result,
              code: op.code,
            }
          : { ok: true, status: "not_received" };
      }
      default:
        throw new KTeamError("mobile_method_forbidden", 403);
    }
  }
  private uploadId(p: MobilePrincipal, value: unknown) {
    const id = text(value, "upload_id");
    if (!/^upload_[a-f0-9]{32}$/.test(id))
      throw new KTeamError("attachment_invalid");
    return (
      "upload_" +
      createHash("sha256")
        .update(p.id + ":" + id)
        .digest("hex")
        .slice(0, 32)
    );
  }
  private async write(p: MobilePrincipal, method: string, i: any, requestId: string) {
    const d = this.deps;
    this.assert(p, method === "approvals.decide");
    switch (method) {
      case "messages.organize": {
        fields(i,["roomId","messageId","action","value","emoji","expectedUpdate"]);
        const roomId=text(i.roomId,"room_id"),messageId=text(i.messageId,"message_id");
        if(typeof i.value!=="boolean" || (i.action!=="pin"&&i.action!=="react") ||
          (i.action==="react"?!messageReactions.includes(i.emoji):i.emoji!==undefined))
          throw new KTeamError("invalid_input");
        await d.conversations.owner(roomId);
        if(this.store.settings(roomId)?.kind==="peer")throw new KTeamError("peer_exchange_forbidden",403);
        const current=(await d.conversations.data(roomId)).messageState?.find((m:any)=>m.messageId===messageId);
        if(i.expectedUpdate!==(current?.updatedAt??null))throw new KTeamError("message_state_changed",409);
        const result=await d.conversations.updateMessage(roomId,{
          messageId,action:i.action,value:i.value,...(i.action==="react"?{emoji:i.emoji}:{}),requestId,
        },()=>this.assert(p));
        d.conversationUpdates.invalidateShared(roomId);
        return {ok:true,mark:roomMessageMarks([result.messageState])[0]};
      }
      case "tasks.review": {
        this.assertReviewer(p);
        const {roomId,taskRef,expectedRevision,expectedHead,expectedHash}=i;
        await d.conversations.owner(roomId);
        if(this.store.settings(roomId)?.kind==="peer")throw new KTeamError("peer_exchange_forbidden",403);
        const eventId=mobileReviewEventId(requestId);
        const result=await acceptDelivery(d.upstream,this.store,roomId,taskRef,{expectedRevision,expectedHead,expectedHash},
          {eventId,assertCurrent:()=>this.assertReviewer(p)});
        const task=result.task as Record<string,unknown>|undefined;
        if(!task||task.taskRef!==taskRef||task.state!=="accepted"||
          task.revision!==expectedRevision+1||task.headId!==eventId)
          throw new KTeamError("mobile_operation_unknown",503);
        return {ok:true,taskRef,state:"accepted",revision:task.revision};
      }
      case "notes.save": {
        fields(i,["roomId","text","expectedRevision","sourceMessageId"]);
        const roomId=text(i.roomId,"room_id");
        if(typeof i.text!=="string"||!i.text.trim()||i.text.length>8192||
          !Number.isSafeInteger(i.expectedRevision)||i.expectedRevision<0)throw new KTeamError("invalid_input");
        await d.conversations.owner(roomId);
        if(this.store.settings(roomId)?.kind==="peer")throw new KTeamError("peer_exchange_forbidden",403);
        const {shared}=await d.conversations.data(roomId);
        if(shared.revision!==i.expectedRevision)throw new KTeamError("conversation_revision_conflict",409);
        const sourceMessageIds:string[]=[...(shared.sourceMessageIds??[])];
        if(i.sourceMessageId!==undefined) {
          const id=text(i.sourceMessageId,"message_id");
          const {message}=await d.conversations.message(roomId,id);
          if(message?.roomId!==roomId||message?.messageId!==id||message?.sender?.kind!=="user"||
            message.sender.userId!=="user.local")throw new KTeamError("notes_source_invalid",403);
          if(!sourceMessageIds.includes(id))sourceMessageIds.push(id);
          if(sourceMessageIds.length>20)throw new KTeamError("notes_source_limit",409);
        }
        const result=await d.conversations.shared(roomId,{
          text:i.text,expectedRevision:i.expectedRevision,sourceMessageIds,requestId,
        },()=>{
          this.assert(p);
          if(this.store.settings(roomId)?.kind==="group"&&this.store.operationsWithPrefix("tool-approval:")
            .some(op=>op.status==="pending"&&(op.roomId===roomId||op.displayRoomId===roomId)))
            throw new KTeamError("notes_pending_approval",409);
        });
        d.conversationUpdates.invalidateShared(roomId);
        return {ok:true,revision:result.shared.revision,sourceWarning:!!result.sourceWarnings?.length};
      }
      case "messages.send": {
        fields(i, [
          "roomId",
          "id",
          "text",
          "createdAt",
          "mentions",
          "replyToMessageId",
        ]);
        const roomId = text(i.roomId, "room_id");
        await d.conversations.owner(roomId);
        const createdAt = text(i.createdAt, "created_at");
        if (!Number.isFinite(Date.parse(createdAt)))
          throw new KTeamError("mobile_time_invalid");
        return d.sendHumanMessage({
          aimp: "1.0",
          id: text(i.id, "message_id"),
          room_id: roomId,
          thread_id: "thread-" + roomId,
          from: "human://kteam.local/user.local",
          to: [],
          mentions: i.mentions ?? [],
          ts: createdAt,
          act: "chat",
          source_level: "principal",
          classification: "internal",
          ...(i.replyToMessageId
            ? { reply_to: text(i.replyToMessageId, "message_id") }
            : {}),
          body: text(i.text, "text", MAX_CHAT_TEXT),
        });
      }
      case "attachments.stage":
        return d.composerAttachments.stage({
          ...i,
          id: this.uploadId(p, i.id),
        });
      case "attachments.cancel":
        return d.composerAttachments.cancel({
          ...i,
          id: this.uploadId(p, i.id),
        });
      case "attachments.send": {
        await new BotCapabilities(d.upstream, this.store).validateCommand(
          text(i.roomId, "room_id"),
          String(i.text ?? ""),
        );
        const r = await d.composerAttachments.send({
          ...i,
          uploadIds: Array.isArray(i.uploadIds)
            ? i.uploadIds.map((id: unknown) => this.uploadId(p, id))
            : i.uploadIds,
        });
        void d.automation.tick();
        return r;
      }
      case "approvals.decide": {
        fields(i, ["id", "expectedHash", "decision"]);
        if (!["allow_once", "allow_window", "deny"].includes(i.decision))
          throw new KTeamError("mobile_approval_scope_forbidden", 403);
        const result = await d.approvals.decide(i, () => this.assert(p, true), {id:p.id,epoch:p.epoch});
        void d.automation.tick();
        return result;
      }
      case "questions.answer":
        return d.automation.privateChats.answer(i);
      case "artifacts.peerReview":
      case "artifacts.reviewDecision": {
        const {roomId,...input}=i;
        await d.conversations.owner(text(roomId,"room_id"));
        const assertCurrent=()=>this.assert(p);
        assertCurrent();
        const result=method==="artifacts.peerReview"
          ?await d.artifactReview.requestPeer(roomId,{...input,requestId},assertCurrent)
          :await d.artifactReview.submit(roomId,input,assertCurrent);
        void d.automation.tick();
        return result;
      }
      case "dailyWork.watch":
      case "dailyWork.preset":
      case "dailyWork.confirm":
      case "dailyWork.refresh":
      case "dailyWork.snooze":
      case "dailyWork.replyDraft": {
        const {roomId,...input}=i;
        const daily=await this.dailyScope(p,roomId);
        const guard=()=>this.assert(p);
        if(method==="dailyWork.watch")return daily.watches.change(input,guard);
        if(method==="dailyWork.preset")return daily.choosePreset(input,guard);
        if(method==="dailyWork.confirm")return daily.confirm(input,guard);
        if(method==="dailyWork.snooze")return daily.snooze(input,guard);
        if(method==="dailyWork.replyDraft")return daily.replyDraft(input,d.automation.assistant.identity().botId,guard);
        fields(input,[]);
        const result=await daily.refresh();
        guard();
        return result;
      }
      case "dailyWork.cardReply":
      case "dailyWork.cardAttention":
      case "dailyWork.cardAddress": {
        const { roomId, ...input } = i;
        const daily = await this.dailyScope(p, roomId);
        const identity = d.automation.assistant.identity();
        const guard = () => this.assert(p);
        if (method === "dailyWork.cardReply") return daily.sendCardReply(input, identity, guard);
        if (method === "dailyWork.cardAddress") return daily.setReplyAddress(input, identity, guard);
        guard();
        return setAssistantDailyAttention(this.store, identity, input);
      }
      case "routines.save":
      case "routines.trial":
      case "routines.pause":
      case "routines.remove": {
        await d.conversations.owner(text(i.roomId,"room_id"));
        const assertCurrent=()=>this.assert(p);
        const routines=d.automation.routines;
        const result=method==="routines.save"?await routines.save({...i,requestId},assertCurrent)
          :method==="routines.trial"?await routines.trial({...i,requestId},assertCurrent)
          :method==="routines.pause"?await routines.pause(i,assertCurrent)
          :await routines.remove(i,assertCurrent);
        if(method==="routines.trial")void d.automation.tick();
        return result;
      }
      case "plugins.install":
        return new Plugins(this.store).install(i);
      case "plugins.change":
        return new Plugins(this.store).change(i);
      case "members.create":
        return d.coordinator.createMember({...i,requestId},{requestSource:"user",assertCurrent:()=>this.assert(p)});
      case "groups.create": {
        fields(i, ["title", "members"]);
        const title = text(i.title, "title", 80).trim();
        if (!title || !Array.isArray(i.members) || i.members.length < 1 || i.members.length > 5)
          throw new KTeamError("invalid_members");
        const selected = i.members.map((value: unknown) => {
          const entry = record(value);
          fields(entry, ["id", "name", "revision"]);
          if (!Number.isSafeInteger(entry.revision)) throw new KTeamError("invalid_members");
          return {id:text(entry.id,"member_id"), name:text(entry.name,"member_name"), revision:entry.revision};
        });
        const memberAgentIds = selected.map(({id}: {id: string}) => id);
        if (new Set(memberAgentIds).size !== selected.length) throw new KTeamError("invalid_members");
        const assertCurrent = () => {
          this.assert(p);
          for (const item of selected) {
            if (item.id === d.automation.assistant.identity()?.botId || this.store.binding(item.id)?.revision !== item.revision)
              throw new KTeamError("group_members_changed", 409);
          }
        };
        return d.coordinator.createGroup({title, memberAgentIds, requestId}, {
          requestSource:"user", assertCurrent,
          checkRoster:(agents:any[]) => {
            const current = this.groupCandidates(agents);
            for (const item of selected) {
              if (!current.some(row => row.id === item.id && row.name === item.name && row.revision === item.revision))
                throw new KTeamError("group_members_changed",409);
            }
          },
        });
      }
      case "work.stageReview":
        return d.conversationUpdates.reviewStage(i,()=>this.assert(p));
      case "rooms.organize": {
        const { roomId, ...input } = i;
        fields(input, input.action === "pin" ? ["action", "pinned", "expectedRevision"] :
          input.action === "read" ? ["action","throughSequence","expectedRevision"] : ["action", "expectedRevision"]);
        if (!["pin", "read", "unread"].includes(String(input.action)) ||
            !Number.isSafeInteger(input.expectedRevision) || Number(input.expectedRevision) < 0)
          throw new KTeamError("sidebar_input_invalid");
        await d.conversations.owner(text(roomId, "room_id"));
        this.assert(p);
        return d.sidebar.control(roomId, input, () => this.assert(p));
      }
      case "work.recover": {
        fields(i, ["roomId", "jobId", "expiredApproval"]);
        const roomId = text(i.roomId, "room_id");
        await d.conversations.owner(roomId);
        const result = await d.workRecovery.continue(roomId, {
          jobId:i.jobId,requestId,expiredApproval:i.expiredApproval,
        }, undefined, () => this.assert(p));
        void d.automation.tick();
        return result;
      }
      case "work.append": {
        await d.conversations.owner(text(i.roomId,"room_id"));this.assert(p);
        const result=await d.automation.inputs!.submit({...i,id:"msg_"+createHash("sha256").update(requestId).digest("hex").slice(0,32)});void d.automation.tick();return result;
      }
      case "work.stopJob": {
        fields(i,["roomId","jobId"]);
        await d.conversations.owner(text(i.roomId,"room_id"));this.assert(p);
        return d.automation.stopWork(i.roomId,text(i.jobId,"job_id"));
      }
      case "work.stop":
        fields(i, ["roomId"]);
        await d.conversations.owner(text(i.roomId, "room_id"));
        return d.automation.pause(i.roomId);
      case "messages.seen": {
        const roomId = text(i.roomId, "room_id");
        await d.conversations.scope(roomId);
        fields(i, ["roomId", "sequences"]);
        if (
          !Array.isArray(i.sequences) ||
          i.sequences.length > 300 ||
          i.sequences.some((v: any) => !Number.isSafeInteger(v) || v < 1)
        )
          throw new KTeamError("invalid_input");
        this.assert(p);
        this.store.markSeen(roomId, i.sequences);
        return { ok: true };
      }
      case "inbox.change": {
        const current = d.inboxSource();
        return d.inboxState.change(i, inboxChangeItems(d.inboxState, current));
      }
      default:
        throw new KTeamError("mobile_method_forbidden", 403);
    }
  }
}
