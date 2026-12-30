import test from "node:test";
import assert from "node:assert/strict";
import {
  isAttachmentEdit, reconcileDraftUploads, stageNotice, pendingTitle, checkDraftUploads, confirmApprovalNotGranted, uploadIssue,
  pendingReference, pendingSummary, receiptText, canRetryWithOriginalId, missingDecisionState, mobileWorkPrompt, pendingApprovalSummary, retryDescription, type PendingOperation,
} from "../src/protocol/mobile-receipt.js";
import {directoryNotice, mobileReadSchedule} from "../src/protocol/mobile-sync.js";
import {approvalCommand,approvalReference} from "../src/protocol/tool-approval-summary.js";
import {mobileDeviceLabel} from "../src/protocol/mobile-pairing.js";
import { draftPhotoType, draftPhotoUri, pickedPhotoName, retiredDraftPhotos } from "../src/protocol/mobile-draft-photo.js";

test("only supported photos get thumbnails and a picker conversion preserves the exported format",()=>{
  assert.deepEqual(["a.PNG","a.b.jpg","剪贴板.JPEG","图.Gif","a.WebP"].map(draftPhotoType),
    ["image/png","image/jpeg","image/jpeg","image/gif","image/webp"]);
  for (const name of ["a.png.txt","a.pdf","png","a.constructor","a.svg","a.__proto__"]) assert.equal(draftPhotoType(name),undefined);
  assert.equal(pickedPhotoName("test.HEIC","/9j/4AAQ"),"test.jpg");
  assert.equal(pickedPhotoName("test.JPEG","/9j/4AAQ"),"test.JPEG");
  assert.equal(pickedPhotoName("test.jpg","iVBORw0KGgoAAA"),"test.png");
  assert.equal(pickedPhotoName("test.HEIC","unsupported"),"test.HEIC");
  for (const value of ["file:///a.jpg","https://invalid.test/image","data:text/html;base64,abcd",{},null,
    "data:image/jpeg;base64,abc","data:image/jpeg;base64,/9j/"+"x".repeat(160*1024)])assert.equal(draftPhotoUri(value),undefined);
});

test("only the original phone handle is retired on a definitive upload, cancel or send receipt",()=>{
  const input={id:"phone",roomId:"work"},stage={method:"attachments.stage",input};
  const receipt={ok:true,upload:{status:"staged",id:"host",file:{name:"test.png"}}};
  assert.deepEqual(retiredDraftPhotos(stage,true,receipt),[]);
  assert.deepEqual(retiredDraftPhotos(stage,true,{...receipt,duplicateOf:"old"}),["phone"]);
  assert.deepEqual(retiredDraftPhotos(stage,true,{ok:true,cancelled:true}),["phone"]);
  assert.deepEqual(retiredDraftPhotos(stage,false),["phone"]);
  const cancel={...stage,method:"attachments.cancel"};
  assert.deepEqual(retiredDraftPhotos(cancel,false),[]);
  assert.deepEqual(retiredDraftPhotos(cancel,true,{ok:true}),["phone"]);
  const send={method:"attachments.send",input:{roomId:"work",id:"message",uploadIds:["phone","other"]}};
  assert.deepEqual(retiredDraftPhotos(send,false),[]);
  assert.deepEqual(retiredDraftPhotos(send,true),["phone","other"]);
  assert.deepEqual(retiredDraftPhotos({...send,method:"messages.send"},true),[]);
});

const approval: PendingOperation = {
  key:"pending:decision", operationId:"decision", createdAt:10, method:"approvals.decide",
  input:{id:"tool-approval:abc12345",decision:"deny",expectedHash:"bound"},
};
const message: PendingOperation = {
  key:"pending:chat", operationId:"chat", createdAt:20, method:"messages.send",
  input:{id:"msg",roomId:"room",text:"草稿"},
};
test("only a staged receipt adds the phone ID, never a duplicate, cancelled or incomplete upload",()=>{
  const input = { roomId:"room", id:"upload_"+"b".repeat(32) };
  const stage = {...message,method:"attachments.stage",input};
  assert.equal(isAttachmentEdit(stage),true);
  assert.equal(canRetryWithOriginalId(stage),false);
  const previous = [{id:"upload_"+"a".repeat(32),name:"上一次.txt"}];
  const receipt = {ok:true,upload:{id:"host-scoped",status:"staged",file:{name:"本次.txt"}}};
  const added = reconcileDraftUploads(previous,stage,receipt);
  assert.deepEqual(added,[...previous,{id:input.id,name:"本次.txt"}]);
  assert.equal(reconcileDraftUploads(added,stage,receipt),added);
  assert.equal(stageNotice(receipt),undefined);
  assert.match(receiptText(stage,{status:"completed",result:receipt}),/原会话草稿/);
  for(const result of [undefined,{ok:true},{ok:true,upload:{status:"writing"}},{ok:true,cancelled:true},
      {ok:true,duplicateOf:"other-device-id"}]) {
    assert.equal(reconcileDraftUploads(previous,stage,result),previous);
    assert.ok(stageNotice(result));
  }
  assert.match(receiptText(stage,{status:"completed",result:{ok:true,duplicateOf:"host-scoped"}}),/未重复添加/);
});
test("desktop attachment updates keep explicit review in the phone draft and ignore replaced handles",()=>{
  const rows = [{id:"A",name:"first.txt"},{id:"B",name:"second.txt"}];
  assert.equal(checkDraftUploads(rows,["A","B"],["staged","staged"]),rows);
  assert.equal(checkDraftUploads(rows,["B"],[]),rows);
  assert.equal(checkDraftUploads(rows,["C"],["attached"]),rows);
  const blocked = checkDraftUploads(rows,["B","A"],["cancelled","busy"]);
  assert.deepEqual(blocked.map(uploadIssue),["电脑正在处理","电脑已移除"]);
  assert.deepEqual(checkDraftUploads(blocked,["A"],["attached"]).map(uploadIssue),["已用于发送","电脑已移除"]);
  assert.deepEqual(checkDraftUploads(blocked,["A","B"],["staged","unavailable"]).map(uploadIssue),[undefined,"附件已失效"]);
  assert.deepEqual(blocked.map(row=>row.id),["A","B"]);
});
test("an explicit removal is replayable by ID, a late send receipt removes only its own consumed uploads",()=>{
  const id = "upload_"+"c".repeat(32);
  const remove = {...message,method:"attachments.cancel",input:{roomId:"room",id}};
  const next = {id:"upload_"+"d".repeat(32),name:"新草稿.txt"};
  const original = [{id,name:"旧消息.txt"},next];
  assert.match(pendingTitle(remove),/移除附件/);
  assert.match(retryDescription(remove,"原会话"),/不会发送消息/);
  assert.equal(canRetryWithOriginalId(remove),true);
  assert.equal(canRetryWithOriginalId({...remove,input:{...remove.input,id:"bad"}}),false);
  assert.deepEqual(reconcileDraftUploads(original,remove,{ok:true}),[next]);
  assert.deepEqual(reconcileDraftUploads(original,remove),original);
  assert.deepEqual(reconcileDraftUploads(original,{
    ...message,method:"attachments.send",input:{...message.input,uploadIds:[id]},
  }),[next]);
});
test("directory connection, cached data and a successfully read empty directory stay separate",()=>{
  assert.match(directoryNotice("loading",false,false)!,/同步/);
  assert.match(directoryNotice("failed",false,false)!,/电脑已连接.*失败/);
  assert.match(directoryNotice("failed",false,true)!,/上次同步/);
  assert.match(directoryNotice("ready",true,true)!,/缓存/);
  assert.match(directoryNotice("loading",true,false)!,/本机没有/);
  assert.equal(directoryNotice("ready",false,false),undefined);
});
test("the work list explains the device role and never prompts a second decision",()=>{
  const request = {id:"tool-approval:1", roomId:"room", toolName:"bash"};
  assert.equal(mobileWorkPrompt(request,true,false).action,"去处理");
  assert.equal(mobileWorkPrompt(request,false,false).label,"等待电脑审批");
  assert.equal(mobileWorkPrompt(request,false,false).action,"查看审批");
  assert.equal(mobileWorkPrompt(request,true,true).label,"审批决定待核对");
  assert.equal(mobileWorkPrompt(request,false,true).action,"查看决定");
  assert.equal(mobileWorkPrompt({id:"q",roomId:"room",question:"确认？"},false,false).label,"等待你回复");
});
test("post-send reads expire and leave unrelated background projections alone",()=>{
  const reply = {reply:3000,decision:0};
  assert.deepEqual(mobileReadSchedule(true,1000,reply),{delay:500,inbox:5000,roster:15000});
  assert.equal(mobileReadSchedule(false,1000,reply).delay,5000);
  assert.deepEqual(mobileReadSchedule(false,1000,{reply:0,decision:3000}),{delay:1000,inbox:1000,roster:15000});
  assert.equal(mobileReadSchedule(false,3000,{reply:0,decision:3000}).delay,5000);
  assert.equal(mobileReadSchedule(true,3000,reply).delay,2000);
});
test("a visible unread list shares inbox polling without increasing the request rate in a room",()=>{
  const idle={reply:0,decision:0};
  assert.deepEqual(mobileReadSchedule(false,1000,idle,true),{delay:5000,inbox:5000,roster:5000});
  assert.equal(mobileReadSchedule(false,1000,idle,false).roster,15000);
  assert.equal(mobileReadSchedule(true,1000,idle,true).roster,15000);
  assert.equal(mobileReadSchedule(false,1000,{...idle,decision:3000},true).roster,5000);
});
test("an old host must still authenticate this phone and confirm the original approval never arrived", async () => {
  const calls: string[] = [];
  const read = async (id: string) => {
    calls.push(id);
    return {ok:true, status:"not_received"};
  };
  const revoked = "mobile_device_revoked";
  assert.equal(await confirmApprovalNotGranted(revoked, undefined, "decision", read), true);
  assert.equal(await confirmApprovalNotGranted("mobile_approval_not_granted", true, "new", read), true);
  assert.equal(await confirmApprovalNotGranted(revoked, true, "current", read), false);
  assert.equal(await confirmApprovalNotGranted("mobile_operation_unknown", undefined, "lost", read), false);
  assert.deepEqual(calls, ["decision","new"]);
  for (const status of ["pending", "completed", "rejected", "unknown"])
    assert.equal(await confirmApprovalNotGranted(revoked, undefined, "decision", async () => ({ok:true,status})),false);
  assert.equal(await confirmApprovalNotGranted(revoked, undefined, "decision", async () => ({status:"not_received"})),false);
  assert.equal(await confirmApprovalNotGranted(revoked, undefined, "decision", async () => { throw Error(revoked); }),false);
});
test("a missing phone request is distinct from a decision recorded elsewhere",()=>{
  const item = {...approval,sourceRoomId:"one"};
  const row = {id:approval.input!.id!,hash:"bound",roomId:"one"};
  const closed = {...row,status:"denied"};
  assert.equal(missingDecisionState(item,{approvals:[row]}),"retry");
  assert.equal(missingDecisionState(item,{recentApprovals:[closed]}),"已拒绝");
  assert.equal(missingDecisionState(item,{recentApprovals:[{...closed,status:"allowed"}]}),"已批准");
  assert.equal(missingDecisionState(item,{recentApprovals:[{...closed,status:"expired"}]}),"已过期");
  for(const other of [{...closed,id:"other"},{...closed,roomId:"two"},{...closed,hash:"changed"}]) {
    assert.equal(missingDecisionState(item,{approvals:[other]}),"unverified");
    assert.equal(missingDecisionState(item,{recentApprovals:[other]}),"unverified");
  }
  assert.equal(missingDecisionState(item,{approvals:[row],recentApprovals:[closed]}),"unverified");
  assert.equal(missingDecisionState(item,{}),"unverified");
});
test("mixed receipts retain the approval reference, distinguish decisions from execution, and flag a different decision",()=>{
  assert.equal(pendingSummary([approval,message]),"2 项待核对 · 审批决定、消息发送");
  assert.equal(pendingReference(approval),"审批编号 ABC12345");
  assert.match(approvalReference({id:approval.input!.id,createdAt:10}),/编号 ABC12345$/);
  const actual=receiptText(approval,{status:"completed",result:{status:"allowed",matchesRequest:false}});
  assert.match(actual,/已批准.*不同/);
  assert.doesNotMatch(actual,/已完成/);
  assert.match(receiptText(message,{status:"unknown"}),/未重新提交/);
  assert.match(receiptText(approval,{status:"completed",result:{status:"denied"}}),/拒绝/);
  assert.match(receiptText(message,{status:"not_received"}),/避免重复/);
  assert.match(receiptText(message,{status:"rejected"}),/未获受理/);
});
test("retries require a complete retained request of a supported kind",()=>{
  for(const item of [message,approval]){
    assert.equal(canRetryWithOriginalId(item),true);
    assert.equal(canRetryWithOriginalId({...item,input:{id:"missing-scope"}}),false);
  }
  const member={...approval,method:"members.create",key:"tool-intent:abc",input:{name:"成员",modelId:"model"}};
  assert.equal(canRetryWithOriginalId(member),true);
  assert.equal(canRetryWithOriginalId({...member,key:"pending:other"}),false);
  assert.equal(canRetryWithOriginalId({...member,method:"work.recover"}),false);
  assert.equal(canRetryWithOriginalId({...member,input:undefined}),false);
  assert.match(receiptText(member,{status:"unknown"}),/电脑.*收件箱/);
});
test("retry confirmation describes the stored intent, never a changed draft or unrecognised grant",()=>{
  assert.match(retryDescription(message,"原会话"),/原会话.*CHAT.*\n.*草稿/);
  assert.match(retryDescription(approval),/ABC12345\n.*拒绝/);
  const withFile = {...message,method:"attachments.send",input:{...message.input,text:"",uploadIds:["file"]}};
  assert.equal(canRetryWithOriginalId(withFile),true);
  assert.match(retryDescription(withFile),/1 个附件/);
  assert.equal(canRetryWithOriginalId({...message,method:"attachments.send"}),false);
  assert.equal(canRetryWithOriginalId({...message,input:{...message.input,text:undefined}}),false);
  assert.equal(canRetryWithOriginalId({...approval,input:{...approval.input,decision:"allow_always"}}),false);
  const description = retryDescription({...message,input:{...message.input,text:"开头\u202e"+"😀".repeat(150)+"结尾"}});
  assert.match(description,/开头⟪U\+202E⟫.*已省略.*结尾/);
  assert.doesNotMatch(description,/\uFFFD/);
});
test("command previews use only the displayed, redacted parameter and device labels expose only the suffix",()=>{
  const display=JSON.stringify({command:"echo [redacted] item-A",workdir:"/shared"});
  assert.equal(approvalCommand("bash",display),"echo [redacted] item-A");
  assert.equal(approvalCommand("bash",display.slice(0,-1)),undefined);
  assert.equal(approvalCommand("mail",display),undefined);
  assert.equal(approvalCommand("bash",'{"command":123}'),undefined);
  assert.equal(mobileDeviceLabel("device-long-name-012abcde"),"012ABCDE");
});
test("retry cards and dialogs use the same scoped command, never a different or unredacted one",()=>{
  const item = {...approval,sourceRoomId:"room"};
  const active = {id:approval.input!.id!,roomId:"room",hash:"bound",toolName:"bash",
    display:JSON.stringify({command:"echo [redacted] \u202eR3X"}),input:{command:"private raw input"}};
  const summary = pendingApprovalSummary(item,active)!;
  assert.match(summary,/隐藏.*\n.*终端命令\necho \[redacted\] ⟪U\+202E⟫R3X/);
  assert.doesNotMatch(summary,/private/);
  assert.ok(retryDescription(item,"小K",active).includes(summary));
  for (const other of [{...active,roomId:"wrong"},{...active,hash:"changed"},{...active,id:"another"}]) {
    assert.equal(pendingApprovalSummary(item,other),undefined);
    assert.doesNotMatch(retryDescription(item,"小K",other),/R3X|private/);
  }
  assert.doesNotMatch(pendingApprovalSummary(item,{...active,display:"{broken"})!,/R3X|private/);
  assert.match(pendingApprovalSummary(item,{...active,toolName:"write",display:"{}",
    fileMutation:{operation:"delete",path:"/tmp/item"}})!,/删除文件\n\/tmp\/item/);
  const note = {...message,method:"notes.save",input:{roomId:"room",expectedRevision:5,text:"原文\u200b"+"新".repeat(121)+"末尾"}};
  assert.match(retryDescription(note,"小K"),/第 5 版.*不会覆盖.*\n原纪要「原文⟪U\+200B⟫.*已省略.*末尾」/);
});
