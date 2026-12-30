import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { MobileFacade } from "../src/mobile/facade.js";
import { TeamStore } from "../src/service/team-store.js";
import { MobileDevices, mobilePairFingerprint } from "../src/mobile/devices.js";
import { MobileGateway } from "../src/mobile/gateway.js";
import { mobileB64 } from "../src/protocol/mobile-wire.js";
import { mobileClient } from "./helpers/mobile-client.js";
import { realUpstreams } from "./helpers/real-upstreams.js";
import { TeamCoordinator } from "../src/service/coordination.js";
import { startHost } from "../src/service/server.js";
import { hostRequest } from "../src/service/client.js";
import { initConfig } from "../src/service/config.js";
import { recordGeneratedFile } from "../src/runtime/generated-file-receipts.js";
import { captureGeneratedFile } from "../src/runtime/generated-files.js";
import { mobileApprovalOperationId } from "../src/protocol/mobile-approval-operation.js";
import {
  mobilePairClaimMaterial,
  mobilePairConfirmation,
  mobilePairConfirmationCode,
} from "../src/protocol/mobile-pairing.js";
test("actual encrypted gateway requires desktop confirmation, independent device identity, persisted restart and immediate connection revocation", async () => {
  const root = mkdtempSync(join(tmpdir(), "kt-mobile-")),
    store = new TeamStore(root),
    devices = new MobileDevices(store);
  devices.configure({ action: "enable" });
  let calls = 0;
  let gateway = new MobileGateway(devices, async () => ({
    ok: true,
    calls: ++calls,
  }));
  let pair: any, phone: any;
  try {
    await gateway.start();
    const { payload } = devices.invite(gateway.port),
      url = "ws://127.0.0.1:" + gateway.port + "/mobile/connect";
    pair = await mobileClient(url, {
      credentialId: payload.inviteId,
      secret: payload.secret,
      publicKey: payload.publicKey,
    });
    await assert.rejects(
      pair.call("rooms.list"),
      /mobile_pair_required|mobile_method/,
    );
    assert.equal((await pair.call("pair", { name: "合成手机" })).pending, true);
    devices.configure({
      action: "approve",
      id: payload.inviteId,
      fingerprint: mobilePairFingerprint(mobileB64(pair.key.publicKey)),
      allowApprovals: true,
    });
    const credential = await pair.call("pair", { name: "合成手机" });
    assert.equal(credential.paired, true);
    assert.equal(credential.allowApprovals, true);
    assert.equal(credential.allowTaskReview,false);
    const saved = {
      credentialId: credential.deviceId,
      secret: credential.secret,
      publicKey: credential.publicKey,
    };
    await pair.call("pair", { action: "finish" });
    pair.close();
    phone = await mobileClient(url, saved, pair.key);
    assert.equal((await phone.call("hello")).calls, 1);
    phone.close();
    await gateway.close();
    gateway = new MobileGateway(new MobileDevices(store), async () => ({
      ok: true,
      calls: ++calls,
    }));
    await gateway.start();
    assert.equal(
      "ws://127.0.0.1:" + gateway.port + "/mobile/connect",
      url,
      "desktop restart must retain the endpoint already saved on the phone",
    );
    phone = await mobileClient(url, saved, pair.key);
    assert.equal((await phone.call("hello")).calls, 2);
    gateway.devices.configure({ action: "revoke", id: saved.credentialId });
    gateway.reconcile();
    await assert.rejects(phone.call("hello"));
    assert.throws(
      () => gateway.devices.authenticate(saved.credentialId),
      /mobile_auth_required/,
    );
  } finally {
    pair?.close();
    phone?.close();
    await gateway.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
test("original host mobile facade reads real rooms and receipts without main credentials, rejects privileged methods and revokes archived Room access", async () => {
  const f = await realUpstreams();
  const root = join(f.root, "host");
  mkdirSync(root, { mode: 0o700 });
  let store = new TeamStore(root);
  const coordinator = new TeamCoordinator(f.upstream, store, 1, {
    catalog: async () => ({ defaultModelId: "fixture" }),
    identity: async () => ({ model: "fixture", fingerprint: "fixture" }),
  });
  let host: any, pair: any, phone: any;
  try {
    const assistant = await coordinator.bootstrap({requestSource:"user"});
    const member = await coordinator.createMember(
      { name: "移动验收员", modelId: "fixture", requestId: "mobile-member" },
      { requestSource: "user" },
    );
    const deliveryMember = await coordinator.createMember(
      { name: "交付员", modelId: "fixture", requestId: "mobile-delivery-member" },
      { requestSource: "user" },
    );
    store.setState("assistant-proactivity", { enabled: false });
    const path = join(f.root, "mobile-report.md");
    writeFileSync(path, "# 合成手机产物\n");
    const offlinePdfPath = join(f.root, "mobile-offline.pdf");
    const offlinePdf = Buffer.from("%PDF-1.4\n% synthetic offline preview\n");
    writeFileSync(offlinePdfPath, offlinePdf);
    for (const actor of [member, deliveryMember]) {
      const jobId = "mobile-file-job:" + actor.roomId;
      store.enqueue(jobId, actor.roomId, "synthetic-origin");
      const job = store.job(jobId);
      job.activeBotId = actor.bot.id;
      job.state = "delivered";
      job.results = [{botId:actor.bot.id,messageId:"synthetic-delivery"}];
      job.workEvidence = [{id:"mobile-proof",kind:"file",path:"mobile-report.md",operation:"write",afterSha256:"a".repeat(64)}];
      store.save(job);
      recordGeneratedFile(store, job, {
        id: "mobile-file-call",
        name: "write",
        state: "completed",
        botId: actor.bot.id,
        file: captureGeneratedFile(path, root, actor.roomId),
      });
      recordGeneratedFile(store, job, {
        id: "offline-pdf", name: "write", state: "completed", botId: actor.bot.id,
        file: captureGeneratedFile(offlinePdfPath, root, actor.roomId),
      });
    }
    store.switchSource(member.bot.id, null, "synthetic");
    store.close();
    initConfig(root, {
      version: 1,
      brokerUrl: f.upstream.options.brokerUrl,
      kswarmUrl: f.upstream.options.kswarmUrl,
    });
    host = await startHost({ root, upstream: f.upstream.options });
    await assert.rejects(
      hostRequest(root, "kteam-companion", "/v1/mobile/settings", {
        action: "enable",
      }),
      /mobile_admin_forbidden/,
    );
    await assert.rejects(
      hostRequest(root, "kteam-companion", "/v1/work/pause-all", {}),
      /app_settings_forbidden/,
    );
    await hostRequest(root, "kteam-main", "/v1/work/pause-all", {});
    assert.equal((await hostRequest(root, "kteam-main", "/v1/status")).workPaused, true);
    await assert.rejects(
      hostRequest(root, "kteam-companion", "/v1/work/resume-all", {}),
      /app_settings_forbidden/,
    );
    await hostRequest(root, "kteam-main", "/v1/work/resume-all", {});
    const settings = await hostRequest(
      root,
      "kteam-main",
      "/v1/mobile/settings",
      { action: "enable" },
    );
    const invite: any = await hostRequest(
      root,
      "kteam-main",
      "/v1/mobile/settings",
      { action: "invite", confirmation: mobilePairConfirmation },
    );
    assert.equal(invite.payload.confirmation, mobilePairConfirmation);
    const url = "ws://127.0.0.1:" + settings.port + "/mobile/connect";
    pair = await mobileClient(url, {
      credentialId: invite.payload.inviteId,
      secret: invite.payload.secret,
      publicKey: invite.payload.publicKey,
    });
    for (const method of ["statusBoard.view", "statusBoard.refresh", "overview.read", "peerExchanges.list", "dailyWork.cardReply"]) {
      await assert.rejects(pair.call(method), /mobile_pair_required/);
    }
    const pending = await pair.call("pair", { name: "隔离验收平板", confirmation: mobilePairConfirmation });
    assert.equal(pending.confirmation, mobilePairConfirmation);
    await assert.rejects(hostRequest(root, "kteam-companion", "/v1/mobile/settings"), /mobile_admin_forbidden/);
    const pairingView: any = await hostRequest(root, "kteam-main", "/v1/mobile/settings");
    const request = pairingView.requests[0];
    const localClaim = createHash("sha256")
      .update(mobilePairClaimMaterial(invite.payload.inviteId, mobileB64(pair.key.publicKey)))
      .digest("hex");
    assert.equal(request.id, invite.payload.inviteId);
    assert.match(request.verificationCode, /^[0-9]{6}$/);
    assert.equal(request.verificationCode, mobilePairConfirmationCode(localClaim));
    for (const wrongClaim of [request.verificationCode, "0".repeat(64)]) {
      await assert.rejects(hostRequest(root, "kteam-main", "/v1/mobile/settings", {
        action: "approve", id: request.id, claimId: wrongClaim,
      }), /mobile_pair_mismatch/);
    }
    await hostRequest(root, "kteam-main", "/v1/mobile/settings", {
      action: "approve",
      id: request.id,
      claimId: request.claimId,
      allowApprovals: true,
    });
    await assert.rejects(hostRequest(root, "kteam-main", "/v1/mobile/settings", {
      action: "approve", id: request.id, claimId: request.claimId,
    }), /mobile_invite_expired/);
    const credential = await pair.call("pair", { name: "隔离验收平板", confirmation: mobilePairConfirmation });
    assert.equal(credential.confirmation, mobilePairConfirmation);
    await pair.call("pair", { action: "finish" });
    pair.close();
    phone = await mobileClient(
      url,
      {
        credentialId: credential.deviceId,
        secret: credential.secret,
        publicKey: credential.publicKey,
      },
      pair.key,
    );
    for (const method of ["statusBoard.view", "statusBoard.refresh"]) {
      await assert.rejects(phone.call(method, { requestSource: "user" }), /unknown_field/);
    }
    assert.deepEqual(await phone.call("statusBoard.view"), { ok: true, neverRan: true });
    const scope = { roomId: assistant.roomId };
    assert.deepEqual(await phone.call("dailyWork.today",scope),{ok:true,config:null,revision:0,items:[],coverage:[],briefs:[]});
    assert.deepEqual(await phone.call("dailyWork.watches",scope),{ok:true,items:[]});
    assert.deepEqual(await phone.call("dailyWork.sources",{...scope,yzj:true}),{ok:true,sources:[]});
    await assert.rejects(phone.call("dailyWork.today",{roomId:member.roomId}),/assistant_scope_required/);
    for(let attempt=0;attempt<2;attempt++)
      await assert.rejects(phone.call("dailyWork.refresh",{...scope,operationId:"unavailable-refresh"}),/daily_source_unavailable/);
    const [board,boardAgain]=await Promise.all([phone.call("statusBoard.refresh"),phone.call("statusBoard.refresh")]);
    assert.deepEqual(board,{ok:true,neverRan:true});
    assert.deepEqual(boardAgain,board);
    const rooms = await phone.call("rooms.list");
    assert.ok(rooms.rooms.some((r: any) => r.roomId === member.roomId));
    const overview = await phone.call("overview.read");
    assert.deepEqual(overview.sections.rooms.value, rooms.rooms);
    assert.ok(overview.sections.bots.value.some((bot: any) => bot.id === member.bot.id));
    const versions = Object.fromEntries(Object.entries(overview.sections).map(([key, section]: [string, any]) => [key, section.version]));
    assert.deepEqual((await phone.call("overview.read", { versions })).sections, {});
    await assert.rejects(phone.call("overview.read", { versions: { rooms: "wrong" } }), /mobile_overview_invalid/);
    await assert.rejects(phone.call("dailyWork.cardReply", {
      roomId: member.roomId, messageId: "other", itemId: "other", choice: 0, operationId: "fixture-wrong-assistant",
    }), /assistant_scope_required/);
    assert.deepEqual(await phone.call("peerExchanges.list", { roomId: member.roomId, originIds: [] }), { ok: true, exchanges: [] });
    await assert.rejects(phone.call("peerExchanges.messages", { roomId: member.roomId, exchangeId: "unknown" }), /peer_exchange_not_found/);
    const mobileRoom = rooms.rooms.find((row: any) => row.roomId === member.roomId);
    const pin = { roomId: member.roomId, action: "pin", pinned: true,
      expectedRevision: mobileRoom.sidebarRevision, operationId: "fixture-pin-room" };
    await phone.call("rooms.organize", pin);
    assert.ok((await phone.call("overview.read", { sections: ["rooms"], versions })).sections.rooms.value
      .find((row: any) => row.roomId === member.roomId)?.pinnedAt);
    await assert.rejects(phone.call("rooms.organize", { ...pin, pinned: false, operationId: "fixture-stale-pin" }), /sidebar_changed/);
    await assert.rejects(phone.call("rooms.organize", { roomId: member.roomId, action: "delete", operationId: "fixture-delete" }), /sidebar_input_invalid/);

    const eligible=await phone.call("groups.candidates",{});
    const selected=eligible.members.find((candidate:any)=>candidate.id===deliveryMember.bot.id);
    assert.ok(selected);
    assert.deepEqual(Object.keys(selected).sort(),["id","name","revision"]);
    const create=(members:unknown[])=>phone.call("groups.create",{operationId:randomUUID(),members,title:"隔离协作组"});
    await assert.rejects(create([]),/invalid_members/);
    await assert.rejects(create([selected,selected]),/invalid_members/);
    await assert.rejects(create([{...selected,revision:selected.revision+1}]),/group_members_changed/);
    await assert.rejects(create([{...selected,name:"其他人"}]),/group_members_changed/);
    await assert.rejects(create([{...selected,requestSource:"user"}]),/field|input/);
    await assert.rejects(phone.call("work.recover", { roomId: member.roomId, jobId: "unknown", operationId: "fixture-wrong-recovery" }), /recovery_unavailable/);
    const approvalId = "tool-approval:" + randomUUID();
    const approvalOperation = mobileApprovalOperationId(approvalId);
    const unfinishedCreation = randomUUID();
    const created = randomUUID();
    const approvalStore = new TeamStore(root);
    try {
      // Existing matching directory data alone must not settle a different request.
      for (const [key,status] of [[unfinishedCreation,"unknown"],[created,"completed"]] as const) {
        approvalStore.saveOperation({
          id:"mobile-operation:"+credential.deviceId+":"+key,
          deviceId:credential.deviceId,method:"members.create",status,
          ...(status==="completed" ? {result:member} : {}),
        },0);
      }
      // The approval decision committed before the phone receipt could finish.
      approvalStore.saveOperation({id:approvalId,roomId:member.roomId,hash:"original-hash",status:"completed",decision:"deny",decidedAt:Date.now()},0);
      approvalStore.saveOperation({id:"mobile-operation:"+credential.deviceId+":"+approvalOperation,method:"approvals.decide",status:"executing",approvalId,expectedHash:"original-hash",decision:"allow_once"},0);
    } finally {
      approvalStore.close();
    }
    assert.equal((await phone.call("operations.get", {operationId:unfinishedCreation})).status,"unknown");
    assert.equal((await phone.call("operations.get", {operationId:created})).result.bot.id,member.bot.id);
    assert.deepEqual(await phone.call("operations.get", {operationId:approvalOperation}), {
      ok:true,status:"completed",result:{ok:true,status:"denied",decision:"deny",matchesRequest:false},
    });
    assert.equal(
      (await phone.call("bots.list")).bots.find(
        (b: any) => b.id === member.bot.id,
      ).name,
      "移动验收员",
    );
    const files = await phone.call("artifacts.list", { roomId: member.roomId });
    const report = files.items.find((file: any) => file.toolCallId === "mobile-file-call");
    assert.equal(report.name, "mobile-report.md");
    assert.doesNotMatch(JSON.stringify(files), new RegExp(f.root));
    assert.equal(
      (
        await phone.call("artifacts.preview", {
          roomId: member.roomId,
          toolCallId: "mobile-file-call",
        })
      ).kind,
      "markdown",
    );
    const pdf = await phone.call("artifacts.preview", { roomId: member.roomId, toolCallId: "offline-pdf" });
    assert.equal(pdf.kind, "download");
    assert.equal(pdf.sha256, files.items.find((file: any) => file.toolCallId === "offline-pdf").sha256);
    assert.deepEqual(Buffer.from(pdf.content, "base64"), offlinePdf);
    writeFileSync(offlinePdfPath, "# Changed after the receipt");
    await assert.rejects(phone.call("artifacts.preview", { roomId: member.roomId, toolCallId: "offline-pdf" }),
      /generated_file_changed/);
    const reviewTarget = {roomId:deliveryMember.roomId,toolCallId:"mobile-file-call"};
    assert.ok((await phone.call("hello")).capabilities.includes("artifact_review_read"));
    const diff = await phone.call("artifacts.review",reviewTarget);
    assert.equal(diff.sha256,report.sha256);
    assert.deepEqual(diff.lines[0],{kind:"context",after:1,text:"# 合成手机产物"});
    assert.equal(diff.decision,undefined);
    const evidenceId="mobile-file-job:"+deliveryMember.roomId;
    const detail=await phone.call("work.detail",{roomId:deliveryMember.roomId,jobId:evidenceId});
    assert.equal(detail.work.workEvidence[0].path,"mobile-report.md");
    assert.equal(detail.work.state,"delivered");
    assert.equal(detail.work.originId,"synthetic-origin");
    assert.ok(detail.work.createdAt);
    assert.equal(detail.work.toolTrace,undefined);
    assert.equal((await phone.call("work.list",{roomId:deliveryMember.roomId})).jobs[0].id,evidenceId);
    await assert.rejects(phone.call("work.detail",{roomId:member.roomId,jobId:evidenceId}),/work_record_not_found/);
    await assert.rejects(phone.call("artifacts.peerReview",{
      ...reviewTarget,operationId:randomUUID(),expectedSha256:diff.sha256,botId:deliveryMember.bot.id,
    }),/artifact_peer_unavailable/);
    const acceptance={...reviewTarget,operationId:randomUUID(),expectedSha256:diff.sha256,action:"accept",notes:[]};
    const accepted=await phone.call("artifacts.reviewDecision",acceptance);
    assert.equal(accepted.decision.status,"accepted");
    assert.deepEqual(await phone.call("artifacts.reviewDecision",acceptance),accepted);
    assert.equal((await phone.call("artifacts.review",reviewTarget)).decision.status,"accepted");

    const plugin={manifestVersion:1,id:"mobile-review",name:"手机评审",version:"1.0.0",
      contributes:{commands:[{id:"review",title:"评审草稿",draft:"请列出风险和待决定事项。"}]}};
    const preview=await phone.call("plugins.preview",{manifest:plugin});
    const installed=await phone.call("plugins.install",{operationId:randomUUID(),manifest:plugin,expectedDigest:preview.digest,expectedRevision:preview.revision});
    assert.equal((await phone.call("plugins.commands")).commands.length,0);
    await phone.call("plugins.change",{operationId:randomUUID(),id:plugin.id,action:"enable",expectedRevision:installed.revision});
    const [command]=(await phone.call("plugins.commands")).commands;
    assert.equal((await phone.call("plugins.draft",{pluginId:command.pluginId,commandId:command.commandId,revision:command.revision})).draft,"请列出风险和待决定事项。");

    const routineRoom=deliveryMember.roomId;
    assert.deepEqual((await phone.call("routines.list",{roomId:routineRoom})).candidates.map((candidate:any)=>candidate.id),[deliveryMember.bot.id]);
    const routineRequest={operationId:randomUUID(),roomId:routineRoom,botId:deliveryMember.bot.id,expectedRevision:0,
      name:"手机周报",prompt:"核对后生成周报",schedule:{kind:"interval",startAt:Date.now()+3600000,minutes:60},
      timeZone:"Asia/Shanghai",maxRuns:5,endAt:null,enabled:true,overlap:"skip"};
    const {routine}=await phone.call("routines.save",routineRequest);
    assert.equal((await phone.call("routines.save",routineRequest)).routine.id,routine.id);
    await assert.rejects(phone.call("routines.pause",{operationId:randomUUID(),roomId:member.roomId,id:routine.id,expectedRevision:routine.revision}),/routine_scope_denied|routine_not_found/);
    const paused=(await phone.call("routines.pause",{operationId:randomUUID(),roomId:routineRoom,id:routine.id,expectedRevision:routine.revision})).routine;
    assert.equal(paused.enabled,false);
    await assert.rejects(phone.call("routines.trial",{operationId:randomUUID(),roomId:routineRoom,id:routine.id,expectedRevision:routine.revision}),/routine_changed/);
    const trialRequest={operationId:randomUUID(),roomId:routineRoom,id:routine.id,expectedRevision:paused.revision};
    const trial=await phone.call("routines.trial",trialRequest);
    assert.deepEqual(await phone.call("routines.trial",trialRequest),trial);
    const tried=(await phone.call("routines.list",{roomId:routineRoom})).items[0];
    assert.equal(tried.runCount,0);
    assert.equal(tried.nextAt,null);
    assert.equal(tried.runs[0].trial,true);
    assert.equal(tried.runs[0].jobId,trial.jobId);
    await phone.call("routines.remove",{operationId:randomUUID(),roomId:routineRoom,id:routine.id,expectedRevision:paused.revision});
    assert.equal((await phone.call("routines.list",{roomId:routineRoom})).items.length,0);

    await assert.rejects(
      phone.call("artifacts.review",{...reviewTarget,action:"accept"}),
      /input|field/,
    );
    await assert.rejects(
      phone.call("artifacts.review.submit",reviewTarget),
      /mobile_method_forbidden/,
    );
    await assert.rejects(phone.call("host.stop"), /mobile_method_forbidden/);
    await assert.rejects(
      phone.call("model.settings"),
      /mobile_method_forbidden/,
    );
    await assert.rejects(
      phone.call("approvals.decide", {
        operationId: randomUUID(),
        id: "synthetic",
        expectedHash: "synthetic",
        decision: "allow_always",
      }),
      /mobile_approval_scope_forbidden/,
    );
    await assert.rejects(
      phone.call("approvals.decide", {
        operationId: "invalid-approved",
        id: "synthetic",
        expectedHash: "synthetic",
        decision: "allow_always",
      }),
      /mobile_approval_scope_forbidden/,
    );

    const operationId = randomUUID(),
      messageId = "msg_" + randomUUID().replace(/-/g, ""),
      send = {
        operationId,
        roomId: member.roomId,
        id: messageId,
        text: "合成手机发送验收\n" + "长文".repeat(800),
        createdAt: new Date().toISOString(),
        mentions: [],
      };
    await assert.rejects(
      phone.call("messages.send", {
        ...send, id: "msg_" + randomUUID().replace(/-/g, ""), operationId: randomUUID(),
        text: "字".repeat(32_769),
      }),
      /invalid_text/,
    );
    const first = await phone.call("messages.send", send);
    const repeated = await phone.call("messages.send", send);
    assert.deepEqual(repeated, first);
    assert.equal(
      (await phone.call("operations.get", { operationId })).status,
      "completed",
    );
    await assert.rejects(
      phone.call("messages.send", { ...send, text: "different" }),
      /mobile_operation_conflict/,
    );
    const history = await phone.call("messages.page", {
      roomId: member.roomId,
      tail: true,
    });
    assert.equal(
      history.messages.filter((m: any) => m.text === send.text).length,
      1,
    );
    const thisRoom={roomId:member.roomId};
    const visible=history.messages.find((m:any)=>m.messageId===first.messageId);
    const currentSidebar=async()=> (await phone!.call("rooms.list")).rooms.find((row:any)=>row.roomId===member.roomId);
    const opened=await currentSidebar();
    const mark={...thisRoom,action:"unread",expectedRevision:opened.sidebarRevision,operationId:randomUUID()};
    const unread=await phone.call("rooms.organize",mark);
    const read={...thisRoom,action:"read",expectedRevision:opened.sidebarRevision,throughSequence:visible.roomSequence,operationId:randomUUID()};
    await assert.rejects(phone.call("rooms.organize",read),/sidebar_changed/);
    assert.equal((await currentSidebar()).manualUnread,true);
    const reopened={...read,operationId:randomUUID(),expectedRevision:unread.sidebarRevision};
    const confirmed=await phone.call("rooms.organize",reopened);
    assert.equal(confirmed.manualUnread,false);
    assert.equal(confirmed.readThrough,visible.roomSequence);
    assert.deepEqual(await phone.call("rooms.organize",reopened),confirmed);
    assert.equal((await currentSidebar()).sidebarRevision,confirmed.sidebarRevision);
    await assert.rejects(phone.call("rooms.organize",{...reopened,throughSequence:0}),/mobile_operation_conflict/);
    await assert.rejects(phone.call("rooms.organize",{...reopened,operationId:randomUUID(),expectedRevision:confirmed.sidebarRevision,
      throughSequence:Number.MAX_SAFE_INTEGER}),/sidebar_input_invalid/);
    await assert.rejects(phone.call("tasks.review",{
      ...thisRoom,operationId:randomUUID(),taskRef:"unverified",expectedRevision:1,
    }),/mobile_review_not_granted/);
    const matches=await phone.call("messages.search",{...thisRoom,query:"合成手机发送验收"});
    assert.deepEqual(matches.messages.map((m:any)=>m.messageId),[first.messageId]);
    const windowInput={...thisRoom,messageIds:[first.messageId]};
    const beforePin=await phone.call("conversations.updates",windowInput);
    const marker={...thisRoom,operationId:randomUUID(),action:"pin",messageId:first.messageId,value:true,expectedUpdate:null};
    const pinned=await phone.call("messages.organize",marker);
    assert.equal(pinned.mark.pinned,true);
    const pinView=await phone.call("conversations.updates",{...windowInput,cursor:beforePin.cursor});
    assert.equal(pinView.shared?.messageState.find((row:any)=>row.messageId===first.messageId)?.pinned,true);
    assert.deepEqual(await phone.call("messages.organize",marker),pinned);
    await assert.rejects(phone.call("messages.organize",{...marker,value:false}),/mobile_operation_conflict/);
    await assert.rejects(phone.call("messages.organize",{...marker,value:false,operationId:randomUUID()}),/message_state_changed/);
    const react={...marker,action:"react",emoji:"👍",expectedUpdate:pinned.mark.updatedAt,operationId:randomUUID()};
    await assert.rejects(phone.call("messages.organize",{...react,emoji:"任意标记",operationId:randomUUID()}),/invalid_input/);
    await assert.rejects(phone.call("messages.organize",{...marker,roomId:deliveryMember.roomId,operationId:randomUUID()}));
    const reacted=await phone.call("messages.organize",react);
    assert.deepEqual(reacted.mark.reactions,["👍"]);
    assert.equal(reacted.mark.pinned,true);
    const reactionView=await phone.call("conversations.updates",{...thisRoom,windowRef:pinView.windowRef});
    assert.deepEqual(reactionView.shared?.messageState[0]?.reactions,["👍"]);
    const details=await phone.call("rooms.details",thisRoom);
    assert.deepEqual(details.messageState.find((row:any)=>row.messageId===first.messageId),reacted.mark);
    assert.ok(!JSON.stringify(details).includes(root));
    assert.equal(details.notes.revision,0);
    const note={...thisRoom,expectedRevision:details.notes.revision,text:"合成共享纪要",operationId:randomUUID()};
    const written=await phone.call("notes.save",note);
    assert.equal(written.revision,1);
    const noteView=await phone.call("conversations.updates",{...thisRoom,windowRef:reactionView.windowRef});
    assert.equal(noteView.shared?.shared.revision,1);
    assert.deepEqual(await phone.call("notes.save",note),written);
    await assert.rejects(phone.call("notes.save",{...note,text:"同号异稿"}),/mobile_operation_conflict/);
    await assert.rejects(phone.call("notes.save",{...note,text:"过期",operationId:randomUUID()}),/conversation_revision_conflict/);
    await assert.rejects(phone.call("notes.save",{...note,expectedRevision:1,sourceMessageIds:["wrong"],operationId:randomUUID()}),/input|field/);
    const readNote=(await phone.call("rooms.details",thisRoom)).notes;
    assert.equal(readNote.text,note.text);
    assert.equal(readNote.revision,1);
    const sourced={...note,operationId:randomUUID(),sourceMessageId:first.messageId,expectedRevision:1};
    await assert.rejects(phone.call("notes.save",{...sourced,operationId:randomUUID(),sourceMessageId:"not-present"}));
    const secondNote=await phone.call("notes.save",sourced);
    assert.equal(secondNote.revision,2);
    assert.deepEqual((await phone.call("rooms.details",thisRoom)).notes.sourceMessageIds,[first.messageId]);
    const noteVersions=(await phone.call("notes.history",thisRoom)).versions;
    assert.deepEqual(noteVersions.map((v:any)=>v.revision),[2,1]);
    assert.deepEqual(Object.keys(noteVersions[0]).sort(),["revision","text","updatedAt"]);
    assert.equal((await phone.call("operations.get",{operationId:note.operationId})).status,"completed");
    const savedView = await phone.call("conversations.updates", { roomId: member.roomId });
    assert.equal(savedView.reset, true);
    assert.ok(savedView.messages.messages.some((message: any) => message.messageId === first.messageId));

    // A wrapped budget error on an older host job still has a counted HTTP receipt.
    const jobStore = new TeamStore(root);
    const blockedId = "mobile-model-429";
    try {
      jobStore.enqueue(blockedId, member.roomId, first.messageId);
      const job = jobStore.job(blockedId);
      jobStore.save({...job,state:"blocked",reason:"model_execution_failed",failure:{
        code:"model_execution_failed",causeCode:"team_budget_exhausted",phase:"model",
        at:new Date().toISOString(),model:"fixture-model",botId:member.bot.id,evidence:"captured",
      }});
      const witness = {version:1,attemptId:randomUUID(),logicalCallId:randomUUID(),adapter:"openai-legacy",attempt:1,kind:"chat",phase:"reserved"};
      jobStore.reserveCall(job,jobStore.settings(member.roomId)!,false,witness);
      jobStore.observeRequest(job,{...witness,phase:"responded",status:429});
    } finally { jobStore.close(); }
    const failureView = await phone.call("conversations.updates", { roomId: member.roomId, cursor: savedView.cursor });
    const failure = failureView.work.jobs.find((job:any)=>job.id===blockedId)?.failure;
    assert.equal(failure?.code,"model_http_429");
    assert.equal(failure?.httpStatus,429);
    assert.equal(failure?.model,"fixture-model");
    const failureDetail = await phone.call("work.detail", {roomId:member.roomId,jobId:blockedId});
    assert.equal(failureDetail.work.diagnostic.httpStatus,429);
    const uploadId = "upload_" + randomUUID().replace(/-/g, "");
    const stageId = randomUUID();
    const upload = {
      operationId: stageId,
      roomId: member.roomId,
      id: uploadId,
      name: "mobile-evidence.md",
      data: Buffer.from("# 合成附件").toString("base64"),
    };
    const staged = await phone.call("attachments.stage",upload);
    assert.equal(staged.upload.status,"staged");
    assert.notEqual(staged.upload.id,uploadId);
    const duplicateId = randomUUID();
    const duplicate = await phone.call("attachments.stage", {
      ...upload,operationId:duplicateId,id:"upload_"+randomUUID().replace(/-/g,""),
    });
    assert.equal(duplicate.duplicateOf,staged.upload.id);
    assert.equal(duplicate.upload,undefined);
    const uploadStatus = (roomId:string,uploadIds:string[]) =>
      phone.call("attachments.status",{roomId,uploadIds});
    assert.deepEqual(await uploadStatus(member.roomId,[uploadId,staged.upload.id]),{
      ok:true,states:["staged","unavailable"],
    });
    assert.deepEqual(await uploadStatus(deliveryMember.roomId,[uploadId]),{ok:true,states:["unavailable"]});
    await assert.rejects(uploadStatus(member.roomId,Array(5).fill(uploadId)),/attachment_invalid/);
    await assert.rejects(uploadStatus(member.roomId,["path"]),/attachment_invalid/);
    assert.deepEqual((await phone.call("operations.get",{operationId:stageId})).result,staged);
    assert.deepEqual((await phone.call("operations.get",{operationId:duplicateId})).result,duplicate);
    const attachmentId = "msg_" + randomUUID().replace(/-/g, "");
    const attachment = await phone.call("attachments.send", {
      operationId: randomUUID(),
      roomId: member.roomId,
      id: attachmentId,
      text: "附件验收",
      uploadIds: [uploadId],
    });
    assert.deepEqual(await uploadStatus(member.roomId,[uploadId]),{ok:true,states:["attached"]});
    phone.close();
    phone = await mobileClient(url, {
      credentialId: credential.deviceId,
      secret: credential.secret,
      publicKey: credential.publicKey,
    }, pair.key);
    const resumed = await phone.call("conversations.updates", {
      roomId: member.roomId, cursor: savedView.cursor,
    });
    assert.equal(resumed.reset, false);
    assert.ok(resumed.messages.messages.some((message: any) => message.messageId === attachment.messageId));
    assert.ok(!resumed.messages.messages.some((message: any) => message.messageId === first.messageId));
    await assert.rejects(phone.call("conversations.updates", {
      roomId: deliveryMember.roomId, cursor: savedView.cursor,
    }), /conversation_cursor_scope/);
    const replaced = await phone.call("conversations.updates", {
      roomId: member.roomId, cursor: "expired-cursor",
    });
    assert.equal(replaced.reset, true);
    assert.ok(replaced.messages.messages.some((message: any) => message.messageId === attachment.messageId));
    const room = (await f.upstream.membership(member.roomId)).room;
    f.broker.room.archiveRoom(
      { roomId: member.roomId, expectedRoomRevision: room.revision },
      {
        sessionId: "mobile-scope-revoked",
        requestSource: "user",
        actor: { kind: "user", userId: "user.local" },
        issuedAt: new Date().toISOString(),
      },
    );
    await assert.rejects(
      phone.call("artifacts.preview", {
        roomId: member.roomId,
        toolCallId: "mobile-file-call",
      }),
      /team_scope_changed/,
    );
    await assert.rejects(phone.call("operations.get",{operationId:approvalOperation}),/team_scope_changed/);
    await assert.rejects(phone.call("operations.get",{operationId:note.operationId}),/team_scope_changed/);
    await assert.rejects(phone.call("rooms.details",thisRoom),/team_scope_changed/);
    await assert.rejects(phone.call("notes.history",thisRoom),/team_scope_changed/);
    await assert.rejects(phone.call("messages.search",{...thisRoom,query:"合成手机"}),/team_scope_changed/);
    await assert.rejects(phone.call("messages.organize",marker),/team_scope_changed/);
    await assert.rejects(phone.call("operations.get",{operationId:created}),/team_scope_changed/);
    const updated = (await phone.call("overview.read", { sections: ["rooms"], versions })).sections;
    assert.ok(updated.rooms);
    assert.ok(!updated.rooms.value.some((row: any) => row.roomId === member.roomId));
    await assert.rejects(phone.call("peerExchanges.list", { roomId: member.roomId, originIds: [] }), /team_scope_changed/);
    const deliveryRoom = (await f.upstream.membership(deliveryMember.roomId)).room;
    f.broker.room.archiveRoom(
      { roomId:deliveryMember.roomId, expectedRoomRevision:deliveryRoom.revision },
      {
        sessionId:"mobile-review-scope-revoked",requestSource:"user",
        actor:{kind:"user",userId:"user.local"},issuedAt:new Date().toISOString(),
      },
    );
    await assert.rejects(phone.call("artifacts.review",reviewTarget),/team_scope_changed/);
    await assert.rejects(phone.call("artifacts.reviewDecision",acceptance),/team_scope_changed/);
    await assert.rejects(phone.call("operations.get",{operationId:acceptance.operationId}),/team_scope_changed/);
  } finally {
    pair?.close();
    phone?.close();
    await host?.close();
    try {
      store.close();
    } catch {}
    await f.close();
  }
});

test("blind remote relay carries actual encrypted device traffic and closes revoked phones", async () => {
  const { startMobileRelay } = await import("../src/mobile/relay.js");
  const relay = await startMobileRelay(
    "synthetic-relay-token-0000000000000000",
  );
  const root = mkdtempSync(join(tmpdir(), "kt-mobile-relay-")),
    store = new TeamStore(root),
    devices = new MobileDevices(store);
  devices.configure({ action: "enable" });
  devices.configure({
    action: "relay",
    url: "ws://127.0.0.1:" + relay.port,
    token: "synthetic-relay-token-0000000000000000",
  });
  const gateway = new MobileGateway(devices, async () => ({
    ok: true,
    private: "synthetic encrypted result",
  }));
  let pair: any, phone: any;
  try {
    const health = await fetch("http://127.0.0.1:" + relay.port + "/health");
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });
    await gateway.start();
    for (let n = 0; n < 100 && gateway.relayStatus !== "connected"; n++)
      await new Promise((r) => setTimeout(r, 20));
    assert.equal(gateway.relayStatus, "connected");
    const invite = devices.invite(gateway.port);
    pair = await mobileClient(invite.payload.relay!, {
      credentialId: invite.payload.inviteId,
      secret: invite.payload.secret,
      publicKey: invite.payload.publicKey,
    });
    await pair.call("pair", { name: "远程合成手机" });
    devices.configure({
      action: "approve",
      id: invite.payload.inviteId,
      fingerprint: mobilePairFingerprint(mobileB64(pair.key.publicKey)),
    });
    const credential = await pair.call("pair", { name: "远程合成手机" });
    await pair.call("pair", { action: "finish" });
    pair.close();
    phone = await mobileClient(
      invite.payload.relay!,
      {
        credentialId: credential.deviceId,
        secret: credential.secret,
        publicKey: credential.publicKey,
      },
      pair.key,
    );
    assert.equal(
      (await phone.call("hello")).private,
      "synthetic encrypted result",
    );
    devices.configure({ action: "revoke", id: credential.deviceId });
    gateway.reconcile();
    await assert.rejects(phone.call("hello"));
  } finally {
    pair?.close();
    phone?.close();
    await gateway.close();
    await relay.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("confirmed re-pairing reuses the proven device identity, rotates credentials and keeps same-name phones separate", async () => {
  const root = mkdtempSync(join(tmpdir(), "kt-mobile-repair-"));
  const store = new TeamStore(root), devices = new MobileDevices(store);
  devices.configure({ action: "enable" });
  const gateway = new MobileGateway(devices, async () => ({ ok: true }));
  const clients: any[] = [];
  try {
    await gateway.start();
    const pairDevice = async (key?: any, approvals = false) => {
      const { payload } = devices.invite(gateway.port);
      const client = await mobileClient("ws://127.0.0.1:" + gateway.port + "/mobile/connect", {
        credentialId: payload.inviteId, secret: payload.secret, publicKey: payload.publicKey,
      }, key);
      clients.push(client);
      assert.equal((await client.call("pair", { name: "我的 iPhone" })).pending, true);
      devices.configure({ action: "approve", id: payload.inviteId, fingerprint: mobilePairFingerprint(mobileB64(client.key.publicKey)), allowApprovals: approvals });
      const credential = await client.call("pair", { name: "我的 iPhone" });
      await client.call("pair", { action: "finish" });
      client.close();
      return { credential, key: client.key };
    };
    const first = await pairDevice(undefined, true);
    const primaryId = first.credential.deviceId;
    for (const name of ["改名\u202E", "A\u200b", "x\ny", " ".repeat(5), "x".repeat(41)])
      assert.throws(() => devices.configure({action:"rename",id:primaryId,name}));
    assert.throws(() => devices.configure({action:"rename",id:primaryId,name:"手机",allowApprovals:false}), /unknown_field/);
    devices.configure({action:"rename",id:primaryId,name:"验收机"});
    const old = await mobileClient("ws://127.0.0.1:" + gateway.port + "/mobile/connect", {
      credentialId: first.credential.deviceId, secret: first.credential.secret, publicKey: first.credential.publicKey,
    }, first.key);
    clients.push(old);
    await old.call("hello");
    assert.ok(devices.view().devices[0].lastConnectedAt);
    assert.equal(new MobileDevices(store).view().devices[0].name,"验收机");
    const second = await pairDevice(first.key);
    assert.equal(second.credential.deviceId, first.credential.deviceId);
    assert.notEqual(second.credential.secret, first.credential.secret);
    assert.equal(devices.view().devices.length, 1);
    assert.equal(devices.view().devices[0].allowApprovals, false);
    assert.equal(second.credential.allowApprovals, false);
    assert.equal(devices.view().devices[0].name,"验收机");
    const restricted = devices.authenticate(second.credential.deviceId).principal;
    assert.throws(() => devices.assert(restricted,true), /mobile_approval_not_granted/);
    assert.doesNotThrow(() => devices.assert(restricted));
    await assert.rejects(old.call("hello"));
    const third = await pairDevice();
    assert.notEqual(third.credential.deviceId, first.credential.deviceId);
    assert.equal(devices.view().devices.length, 2);
    devices.configure({ action: "revoke", id: second.credential.deviceId });
    assert.throws(() => devices.assert(restricted), /mobile_device_revoked/);
    assert.throws(() => devices.configure({action:"rename",id:primaryId,name:"撤销后"}), /mobile_device_missing/);
    assert.doesNotThrow(() => devices.assert(devices.authenticate(third.credential.deviceId).principal));
    const fourth = await pairDevice(first.key);
    assert.equal(fourth.credential.deviceId, first.credential.deviceId);
    assert.equal(devices.view().devices.length, 2);
    assert.equal(devices.view().devices.find((d: any) => d.id === fourth.credential.deviceId)?.revokedAt, undefined);
    const reopened = new MobileDevices(store);
    assert.equal(reopened.view().devices.length, 2);
  } finally {
    clients.forEach(c => c.close());
    await gateway.close(); store.close(); rmSync(root, { recursive: true, force: true });
  }
});

test("retired mobile panels never disclose stored results or repeat an uncertain operation", async () => {
  const root = mkdtempSync(join(tmpdir(), "kt-mobile-history-")), store = new TeamStore(root);
  try {
    const deviceId = randomUUID(), method = "dailyWork.refresh", input = {roomId:"private"};
    const digest = createHash("sha256").update(JSON.stringify({method,input})).digest("hex");
    new MobileDevices(store).configure({action:"enable"});
    const state = store.state("mobile-devices:v1");
    state.devices.push({id:deviceId,epoch:1,psk:mobileB64(Buffer.alloc(32,1))});
    store.setState("mobile-devices:v1",state);
    const devices = new MobileDevices(store), {principal} = devices.authenticate(deviceId);
    const facade = new MobileFacade({},store,devices);
    const oldBoard = {blocks:{needsYou:["private"]}};
    store.setState("status-board:v1",oldBoard);
    for(const action of ["statusBoard.view","statusBoard.refresh"]){
      assert.deepEqual(await facade.call(principal,action,{}),{ok:true,neverRan:true});
      await assert.rejects(facade.call({...principal,epoch:0},action,{}),/mobile_device_revoked/);
    }
    assert.deepEqual(store.state("status-board:v1"),oldBoard);
    for(const status of ["completed","unknown"]){
      const operationId = randomUUID(), id = "mobile-operation:"+deviceId+":"+operationId;
      const old = store.saveOperation({id,status,method,digest,roomId:input.roomId,messageId:"old",result:{private:true}},0);
      const check = facade.call(principal,"operations.get",{operationId});
      if(status==="completed")await assert.rejects(check,/daily_source_unavailable/);
      else assert.deepEqual(await check,{ok:true,status,code:undefined});
      await assert.rejects(facade.call(principal,method,{...input,operationId}),
        status==="completed"?/daily_source_unavailable/:/mobile_operation_unknown/);
      await assert.rejects(facade.call(principal,method,{roomId:"other",operationId}),/mobile_operation_conflict/);
      assert.deepEqual(store.operation(id),old);
    }
  } finally {
    store.close();
    rmSync(root,{recursive:true,force:true});
  }
});
