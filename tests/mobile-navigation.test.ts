import test from "node:test";
import assert from "node:assert/strict";
import {beginRoomVisit,inboxNotices,inRoomFilter,isSendShortcut,matchesQuery,memberLabels,workCategory} from "../src/protocol/mobile-navigation.js";
import {mobileMilestones} from "../src/protocol/activity-records.js";
import {acceptedReview,combineNoteDraft,roomMessageMarks,sameNoteDraft,taskLabel,validNoteDraft} from "../src/protocol/mobile-room-details.js";
import {canRetryWithOriginalId, pendingTitle, retryDescription, type PendingOperation} from "../src/protocol/mobile-receipt.js";
import {isMobileWrite} from "../src/protocol/mobile-write-entry.js";
import {deliveryReviewText} from "../src/protocol/message-attachments.js";

test("a room visit acknowledges only the last fully visible message, once, at the displayed revision",()=>{
  const row={roomId:"r",sidebarRevision:2,unread:true,manualUnread:true,lastMessage:{roomSequence:8}};
  const tail={roomId:"r",messageId:"m",roomSequence:8,sender:{kind:"agent"}};
  const visit=beginRoomVisit(row);
  assert.ok(isMobileWrite("messages.seen")&&isMobileWrite("rooms.organize"));
  assert.equal(visit.read(row,undefined,"m"),undefined);
  assert.equal(visit.read(row,tail,"older"),undefined);
  assert.equal(visit.read(row,{...tail,roomId:"other"},"m"),undefined);
  assert.equal(visit.read({...row,roomId:"other"},tail,"m"),undefined);
  assert.equal(visit.read(row,{...tail,roomSequence:6},"m"),undefined);
  assert.deepEqual(visit.read(row,tail,"m"),{roomId:"r",action:"read",throughSequence:8,expectedRevision:2});
  // A repeated visibility event or a reconnect is not a second submission.
  assert.equal(visit.read(row,tail,"m"),undefined);
  visit.confirm({sidebarRevision:3,readThrough:8,manualUnread:false});
  visit.confirm({sidebarRevision:2,readThrough:7,manualUnread:false});
  assert.equal(visit.read(row,{...tail,roomSequence:9,messageId:"m2"},"m2")?.expectedRevision,3);
});

test("manual unread from another client survives an open room, polling and a later reply",()=>{
  const row={roomId:"r",sidebarRevision:2,unread:false,lastMessage:{roomSequence:1}};
  const tail={roomId:"r",messageId:"m",roomSequence:1,sender:{kind:"agent"}};
  const visit=beginRoomVisit(row);
  assert.equal(visit.read(row,tail,"m"),undefined);
  assert.equal(visit.read(row,{...tail,roomSequence:2,sender:{kind:"user"}},"m"),undefined);
  const incoming={...tail,messageId:"new",roomSequence:3};
  assert.equal(visit.read(row,incoming,"new")?.expectedRevision,2);
  const manual={...row,sidebarRevision:3,unread:true,manualUnread:true};
  assert.equal(visit.read(manual,{...tail,roomSequence:4},"m"),undefined);
  assert.equal(beginRoomVisit(row).read(manual,incoming,"new"),undefined);
  assert.equal(beginRoomVisit(manual).read(manual,incoming,"new")?.expectedRevision,3);
  assert.equal(beginRoomVisit({roomId:"r"}).read({roomId:"r"},tail,"m")?.expectedRevision,0);
});

test("review text belongs to the exact conversation and delivery, independent of loaded chat pages",()=>{
  const answer={roomId:"r",messageId:"m",text:"正文".repeat(3000)};
  assert.equal(deliveryReviewText("r","m",answer),answer.text);
  for(const other of [undefined,{...answer,roomId:"other"},{...answer,messageId:"new"},{...answer,text:"  "},{...answer,text:4}])
    assert.equal(deliveryReviewText("r","m",other),undefined);
});

test("member labels disambiguate duplicate names without editing the member record or aliasing identical suffixes",()=>{
  const roster=[{id:"north-abc123",name:"物流"},{id:"south-def456",name:"物流 · KTeam 123456"},{id:"k",name:"小K助理 · KTeam 000001"}];
  const labels=memberLabels(roster);
  assert.equal(labels.get("k"),"小K助理");
  assert.equal(labels.get("north-abc123"),"物流 · ABC123");
  assert.equal(labels.get("south-def456"),"物流 · DEF456");
  assert.equal(roster[1]?.name,"物流 · KTeam 123456");
  const same=memberLabels([{id:"north-common",name:"复核员"},{id:"south-common",name:"复核员"}]);
  assert.equal(new Set(same.values()).size,2);
});

test("quick switcher matches multiple words across the room, its roster and previews without broadening filters",()=>{
  assert.ok(matchesQuery(" 小k  R3c ","小K助理","计划 R3C"));
  assert.ok(matchesQuery("物流 春日","春日小组","物流核对员"));
  assert.ok(!matchesQuery("物流 春日","春日小组"));
  assert.ok(matchesQuery("  ",undefined));
  assert.ok(inRoomFilter({kind:"group"},"群聊"));
  assert.ok(!inRoomFilter({kind:"group"},"未读"));
  assert.ok(inRoomFilter({kind:"direct",pinnedAt:"2026-01-01"},"置顶"));
  assert.ok(!inRoomFilter({kind:"direct",unread:true},"群聊"));
});

test("one creation stays visible for each exact request, and interrupted and unknown work do not share a category",()=>{
  const continued={id:"recovery-12345678",state:"delivered"};
  const notices=inboxNotices({
    creations:[{id:"a",kind:"group",title:"同名群"},{id:"b",kind:"group",title:"同名群"}],
    jobs:[{id:"old",state:"blocked",continued},{id:"uncertain",state:"unknown",continued},
      {id:"new",state:"blocked",reason:"group_plan_invalid"}],
    proposals:[{id:"p"}],peerMails:[{id:"m"}],
  },[{creationId:"a"}]);
  assert.deepEqual(notices.map(row=>row.item.id),["old","uncertain","new","b","p","m"]);
  assert.deepEqual(notices.filter(row=>row.kind==="job"&&row.history).map(row=>row.item.id),["old"]);
  assert.match(notices[0]!.hint,/已提交答复.*12345678/);
  assert.match(notices[1]!.hint,/未知/);
  assert.match(notices[2]!.hint,/尚未派发/);
  assert.equal(workCategory("blocked",continued),"已结束");
  assert.equal(workCategory("delivered",undefined,true),"需核对");
  assert.equal(workCategory("delivered",continued,true),"已结束");
  assert.equal(workCategory("unknown",continued),"需核对");
  assert.equal(workCategory("waiting"),"进行中");
  assert.equal(workCategory("blocked"),"需核对");
  assert.equal(workCategory("future"),"需核对");
});

test("only deliberate send shortcuts go through, never IME commit, key repeat or line break",()=>{
  const send={key:"Enter",ctrlKey:true};
  assert.ok(isSendShortcut(send));
  assert.ok(isSendShortcut({key:"Enter",metaKey:true}));
  for(const override of [{isComposing:true},{keyCode:229},{repeat:true},{key:" "},{altKey:true},{shiftKey:true},{ctrlKey:false}])
    assert.ok(!isSendShortcut({...send,...override}));
});

test("compact milestones describe a request without leaking command content or claiming it ran",()=>{
  const steps=mobileMilestones({state:"waiting",toolTrace:[
    {type:"tool_started",name:"bash",input:"secret-tool-input",startedAt:"2026-01-02T03:04:05Z"},
    {type:"tool_started",name:"private-name",state:"secret-state"},
    {type:"run_suspended",name:"secret-title",result:"secret-result"},
    {type:"constructor",name:"secret-event"},
  ]});
  assert.equal(steps.steps.length,3);
  assert.equal(steps.steps[0]!.status,"已发起调用请求");
  assert.equal(steps.steps[1]!.label,"工具操作");
  assert.equal(steps.steps[2]!.status,"已暂停");
  assert.doesNotMatch(JSON.stringify(steps),/secret|private/);
  const many=mobileMilestones({state:"delivered",toolTrace:Array.from({length:40},()=>({name:"read",state:"completed"}))});
  assert.ok(many.limited);
  assert.equal(many.steps.length,20);
});

test("marks and drafts retain only allowed reactions, and combining a note never silently truncates a draft",()=>{
  const note={roomId:"r",revision:0,text:"本机草稿"};
  assert.ok(validNoteDraft(note,"r"));
  assert.ok(!validNoteDraft({...note},"not-r"));
  assert.ok(!validNoteDraft({...note,revision:-1},"r"));
  assert.ok(!validNoteDraft({...note,text:42},"r"));
  assert.ok(sameNoteDraft({...note},note));
  assert.ok(!sameNoteDraft({...note,sourceMessageId:"m"},note));
  assert.ok(!sameNoteDraft({...note,revision:1},note));
  assert.ok(!sameNoteDraft({...note,text:"已补充"},note));
  const mark={messageId:"m",pinned:true,reactions:["👍","👍","not-a-reaction"],updatedAt:"now"};
  assert.deepEqual(roomMessageMarks([mark]),[{...mark,reactions:["👍"]}]);
  assert.equal(taskLabel("accepted"),"已验收");
  assert.equal(taskLabel("constructor"),"请核对状态");
  assert.equal(combineNoteDraft("甲","乙"),"甲\n\n乙");
  assert.equal(combineNoteDraft("甲","甲乙"),"甲乙");
  assert.equal(combineNoteDraft("甲乙","乙"),"甲乙");
  assert.equal(combineNoteDraft("甲".repeat(8192),"乙").length,8195);
});

test("the exact review receipt retires a stale review button before the next work refresh",()=>{
  const task={taskRef:"task-a",revision:4,state:"delivered",canReview:true};
  const receipt={ok:true,taskRef:task.taskRef,revision:5,state:"accepted"};
  const confirmed=acceptedReview(task,receipt);
  assert.deepEqual(confirmed,{...receipt,canReview:false});
  assert.deepEqual(acceptedReview(task,confirmed),confirmed);
  assert.equal(task.state,"delivered");
  for(const change of [{ok:false},{taskRef:"other"},{state:"unknown"},{revision:4},{revision:6}])
    assert.equal(acceptedReview(task,{...receipt,...change}),undefined);
  for(const row of [{...task,revision:6},{...task,state:"cancelled"},{...task,state:"accepted"}])
    assert.equal(acceptedReview(row,receipt),undefined);
  assert.equal(acceptedReview(task,undefined),undefined);
});

test("a manual retry requires an unchanged, scoped original including review version, head and hash",()=>{
  const base={key:"tool-intent:digest",operationId:"a",createdAt:1,sourceRoomId:"room"};
  const review:PendingOperation={...base,method:"tasks.review",
    input:{roomId:"room",taskRef:"task_01234567",expectedRevision:3,expectedHead:"msg",expectedHash:"head"}};
  const notes={...base,method:"notes.save",input:{roomId:"room",text:"清单",expectedRevision:0}};
  const react={...base,method:"messages.organize",input:{roomId:"room",messageId:"m",action:"react",emoji:"👍",value:true,expectedUpdate:null}};
  for(const row of [review,notes,react]){
    assert.ok(isMobileWrite(row.method!));
    assert.ok(canRetryWithOriginalId(row));
    assert.ok(!canRetryWithOriginalId({...row,sourceRoomId:"another"}));
    assert.ok(!canRetryWithOriginalId({...row,key:"pending:else"}));
  }
  assert.equal(pendingTitle(review),"任务验收");
  assert.match(retryDescription(review),/01234567.*第 3 版/);
  assert.ok(!canRetryWithOriginalId({...review,input:{...review.input,expectedHash:undefined}}));
  assert.ok(!canRetryWithOriginalId({...notes,input:{...notes.input,expectedRevision:-1}}));
  assert.ok(!canRetryWithOriginalId({...react,input:{...react.input,emoji:"arbitrary"}}));
  const bot={id:"bot",name:"成员",revision:2};
  const group={...base,method:"groups.create",input:{title:"群",members:[bot]}};
  assert.ok(canRetryWithOriginalId(group));
  assert.ok(!canRetryWithOriginalId({...group,input:{title:"群",members:[bot,bot]}}));
  assert.ok(!isMobileWrite("messages.search"));
  assert.ok(!isMobileWrite("rooms.details"));
});
