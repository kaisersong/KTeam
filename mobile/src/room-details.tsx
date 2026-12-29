import {useCallback, useEffect, useRef, useState, type ComponentRef} from "react";
import {KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, View} from "react-native";
import * as Clipboard from "expo-clipboard";
import {deliveryReviewText,messageDisplayText} from "../../src/protocol/message-attachments";
import {matchesQuery} from "../../src/protocol/mobile-navigation";
import {acceptedReview,combineNoteDraft,messageReactions,taskLabel,type RoomDetails,type MessageMark,type NoteDraft} from "../../src/protocol/mobile-room-details";
import {useDialog} from "./action-dialog";
import {ToolButton,type ToolProps} from "./conversation-tools";
import {Choices,QueryField} from "./search-controls";
import {availableDetailSections,mobileMethodUnavailable,type DetailSection} from "./chat-interaction";
import {TouchButton} from "./touch";

const errors:Record<string,string>={
 mobile_method_forbidden:"当前电脑未开放此操作，请在电脑上处理。",
 notes_pending_approval:"群里有正在等待的审批。请先处理审批，再保存纪要。",
 notes_source_invalid:"只能引用当前会话中自己发出的消息。",
 notes_source_limit:"纪要已有 20 条来源，请移除本次新增的来源或在电脑上整理。",
 room_scope_mismatch:"来源消息已不可用，请核对后移除该来源。",
 conversation_revision_conflict:"纪要已在另一端更新。草稿已保留，请对照最新内容。",
 message_state_changed:"消息标记已在另一端更新，请核对最新状态。",
 mobile_review_not_granted:"此设备没有验收权限，请在电脑上处理。",
 review_delivery_unavailable:"交付凭据暂未核实，请先在电脑上核对原任务。",
 review_delivery_changed:"任务已更新，未验收旧版。请核对最新内容。",
 aimp_task_revision_conflict:"任务已更新，请重新核对交付版本。",
 mobile_operation_unknown:"结果待核对。请在待办里查看原请求，避免重复操作。",
};
const explain=(error:unknown)=>errors[error instanceof Error?error.message:""]??"暂时无法核对，请刷新重试。";

function useDetails(roomId:string,call:ToolProps["call"],disabled:boolean){
 const [view,setView]=useState<RoomDetails>(),[failure,setFailure]=useState<{error:string;unavailable:boolean}>(),[reading,setReading]=useState(false);
 const sequence=useRef(0);
 const refresh=useCallback(async()=>{
  const token=++sequence.current;
  if(disabled)return;
  setReading(true);setFailure(undefined);
  try{
   const data=await call("rooms.details",{roomId});
   if(sequence.current===token&&data.roomId===roomId)setView(data);
  }catch(reason){
   if(sequence.current!==token)return;
   const unavailable=mobileMethodUnavailable(reason);
   if(unavailable)setView(undefined);
   setFailure({error:explain(reason),unavailable});
  }
  finally{if(sequence.current===token)setReading(false);}
 },[call,roomId,disabled]);
 useEffect(()=>{void refresh();return ()=>{sequence.current++;};},[refresh]);
 return {view,error:failure?.error,unavailable:failure?.unavailable===true,reading,refresh};
}

type Task = {
 taskRef:string;revision:number;headId:string;headHash:string;state:string;
 terms?:{description?:string};deliveryId?:string;canReview?:boolean;
};
type Work = {
 tasks?:Task[];tasksLimited?:boolean;
 jobs?:{id:string;originId?:string;task?:{taskRef:string};results?:{taskRef?:string}[]}[];
};

function DeliveryReview({colors,roomId,deliveryId,call,saving,onPass,onCancel}:
 Pick<ToolProps,"colors"|"call">&{
  roomId:string;deliveryId:string;saving:boolean;onPass:()=>void;onCancel:()=>void;
 }){
 const [answer,setAnswer]=useState<string>(),[error,setError]=useState(false),[attempt,retry]=useState(0);
 useEffect(()=>{
  let current=true;
  setAnswer(undefined);setError(false);
  void call("messages.get",{roomId,messageId:deliveryId}).then(({message})=>{
   if(!current)return;
   const text=deliveryReviewText(roomId,deliveryId,message);
   if(text)setAnswer(text);
   else setError(true);
  }).catch(()=>{if(current)setError(true);});
  return ()=>{current=false;};
 },[roomId,deliveryId,call,attempt]);
 return <View style={{gap:10}}>
  <Text accessibilityLiveRegion="polite" style={[s.title,{color:colors.text}]}>
   {error?"暂时无法读取交付":answer?"本次交付":"正在读取交付…"}
  </Text>
  {!!answer&&<>
   <Text selectable style={[s.body,{color:colors.text}]}>{answer}</Text>
   <Text style={[s.hint,{color:colors.muted}]}>确认后将记录为已验收。请核对以上内容。</Text>
  </>}
  <View style={s.actions}>
   <ToolButton colors={colors} disabled={saving} onPress={onCancel}>取消</ToolButton>
   {error&&<ToolButton colors={colors} onPress={()=>retry(value=>value+1)}>重新读取交付</ToolButton>}
   {!!answer&&<ToolButton colors={colors} disabled={saving} onPress={onPass}>{saving?"正在验收…":"确认验收通过"}</ToolButton>}
  </View>
 </View>;
}

function NoteHistory({roomId,colors,call,disabled}:Pick<ToolProps,"colors"|"call"|"disabled">&{roomId:string}){
 const [versions,show]=useState<{text:string;revision:number;updatedAt:string}[]>();
 const [expanded,expand]=useState<number>(),[reading,setReading]=useState(false),[error,setError]=useState("");
 const load=async()=>{
  if(versions){show(undefined);expand(undefined);return;}
  setReading(true);setError("");
  try{
   const data=await call("notes.history",{roomId});
   if(data.roomId===roomId)show(data.versions);
  }catch(reason){setError(explain(reason));}
  finally{setReading(false);}
 };
 return <>
  <ToolButton colors={colors} disabled={disabled||reading} onPress={()=>void load()}>
    {reading?"读取中…":versions?"收起历史版本":"查看历史版本"}
  </ToolButton>
  {!!error&&<Text style={[s.hint,{color:colors.muted}]}>{error}</Text>}
  {versions&&<Text style={[s.hint,{color:colors.muted}]}>仅供查看，最多显示最近 30 版。</Text>}
  {versions?.map(version=><View key={version.revision} style={[s.card,{backgroundColor:colors.panel,borderColor:colors.line}]}>
   <TouchButton accessibilityRole="button" accessibilityState={{expanded:expanded===version.revision}}
    style={{minHeight:44,justifyContent:"center"}} onPress={()=>expand(expanded===version.revision?undefined:version.revision)}>
    <Text style={[s.body,{color:colors.green}]}>第 {version.revision} 版 · {new Date(version.updatedAt).toLocaleString("zh-CN")} {expanded===version.revision?"收起":"展开"}</Text>
   </TouchButton>
   <Text style={[s.body,{color:colors.text}]} selectable numberOfLines={expanded===version.revision?undefined:2}>{version.text||"空白纪要"}</Text>
  </View>)}
 </>;
}

export function DetailsPanel({colors,roomId,disabled,mutate,call,work,stale,onMessage,onWork,person,originText,draft,setDraft,draftReady,draftStatus,pending,canReview,onRefresh,checkingTasks,onPending}:ToolProps&{
 roomId:string;work?:Work;stale:boolean;onMessage:(id:string,label:string)=>void;
 onWork:(id:string)=>void;person:(id:string)=>string;originText:(id:string)=>string|undefined;
 draft?:NoteDraft;setDraft:(draft?:NoteDraft)=>void;draftReady:boolean;draftStatus?:"stored"|"saving"|"failed";pending:boolean;
 canReview:boolean;onRefresh:()=>void;checkingTasks:(string|undefined)[];onPending:()=>void;
}){
 const [selected,choose]=useState<DetailSection>(draft?"共享纪要":"任务");
 const dialog=useDialog();
 const scroll=useRef<ComponentRef<typeof ScrollView>>(null);
 const {view,reading,error,unavailable,refresh}=useDetails(roomId,call,disabled);
 const sections=availableDetailSections(unavailable,!!draft,pending);
 const section=sections.includes(selected)?selected:"任务";
 const [notice,tell]=useState(""),[saving,write]=useState(false);
 const [confirm,setConfirm]=useState<string>(),[taskMessage,setTaskMessage]=useState("");
 const [reviews,setReviews]=useState(()=>new Map<string,ReturnType<typeof acceptedReview>>());
 const [searching,search]=useState(false),[query,changeQuery]=useState(""),[onlyReview,filterReview]=useState(false);
 const guard=useRef(false),live=useRef(true);
 useEffect(()=>{live.current=true;return()=>{live.current=false;};},[]);
 const notes=view?.notes,conflict=notes&&draft&&draft.revision!==notes.revision;
 const savedRevision=useRef<number|undefined>(undefined);
 useEffect(()=>{
  if(notes&&savedRevision.current!==undefined&&notes.revision>savedRevision.current){
   savedRevision.current=undefined;
   tell("");
  }
 },[notes?.revision]);
 const discard=()=>{
  const close=()=>{tell("");setDraft();};
  if(draft&&draft.text!==notes?.text)dialog("放弃纪要草稿？","电脑上的纪要不会改变。",[
   {text:"保留草稿",style:"cancel"},{text:"放弃草稿",style:"destructive",onPress:close},
  ]);
  else close();
 };
 const pins=view?.messageState.filter(item=>item.pinned)??[];
 const tasks=(work?.tasks??[]).map(row=>{
  const receipt=acceptedReview(row,reviews.get(row.headId));
  const task=receipt?{...row,...receipt}:row;
  const job=work?.jobs?.find(row=>row.task?.taskRef===task.taskRef||row.results?.some(r=>r.taskRef===task.taskRef));
  const origin=(job?.originId&&originText(job.originId))||task.terms?.description;
  return {task,job,origin};
 }).reverse();
 const delivered=tasks.filter(({task})=>task.state==="delivered");
 const visible=(onlyReview?delivered:tasks).filter(({task,origin})=>
   matchesQuery(query,task.taskRef,taskLabel(task.state),origin,task.terms?.description));
 const review=async(task:Task)=>{
  if(!canReview||disabled||guard.current||stale||confirm!==task.headId||!task.canReview||
   task.state!=="delivered"||!task.deliveryId||checkingTasks.includes(task.taskRef))return;
  guard.current=true;write(true);setTaskMessage("");
  try{
   const receipt=await mutate("tasks.review",{roomId,taskRef:task.taskRef,expectedRevision:task.revision,
    expectedHead:task.headId,expectedHash:task.headHash});
   if(!live.current)return;
   const accepted=acceptedReview(task,receipt);
   if(!accepted)throw Error("mobile_operation_unknown");
   setReviews(previous=>new Map(previous).set(task.headId,accepted));
   setTaskMessage("任务 "+task.taskRef.slice(-8).toUpperCase()+" 已验收");
  }catch(reason){if(live.current)setTaskMessage(explain(reason));}
  finally{
   guard.current=false;
   if(live.current){write(false);setConfirm(undefined);onRefresh();}
  }
 };
 const save=async()=>{
  if(!draft||!draft.text.trim()||guard.current||disabled||conflict||pending||!notes||error)return;
  guard.current=true;write(true);tell("");
  try{
   const receipt=await mutate("notes.save",{roomId,text:draft.text,expectedRevision:draft.revision,
    ...(draft.sourceMessageId?{sourceMessageId:draft.sourceMessageId}:{})});
   if(!live.current)return;
   savedRevision.current=receipt.revision;
   tell("纪要已保存 · 第 "+receipt.revision+" 版"+(receipt.sourceWarning?"，部分来源未能核验。":""));
  }catch(reason){if(live.current)tell(explain(reason));}
  finally{
   if(live.current){await refresh();write(false);scroll.current?.scrollTo({y:0});}
   guard.current=false;
  }
 };
 const card=[s.card,{borderColor:colors.line,backgroundColor:colors.panel}];
 const text=[s.body,{color:colors.text}],muted=[s.hint,{color:colors.muted}];
 return <KeyboardAvoidingView style={{flex:1}} behavior={Platform.OS==="ios"?"padding":"height"}>
  {sections.length>1&&<View style={{paddingHorizontal:14}}><Choices colors={colors} options={sections} value={section}
    onChange={value=>{setConfirm(undefined);choose(value);}}/></View>}
  <ScrollView key={section} ref={scroll} contentContainerStyle={s.page} keyboardShouldPersistTaps="handled">
   {sections.length===1&&<Text style={[s.title,{color:colors.text}]}>任务</Text>}
   {(disabled||error&&!unavailable||reading&&!view)&&<Text accessibilityLiveRegion="polite" style={muted}>
    {disabled?"已离线 · 当前内容可能不是最新":error||"正在同步会话…"}
   </Text>}
   {section==="任务"&&<>
    {!!checkingTasks.length&&<ToolButton colors={colors} onPress={onPending}>去待办核对验收</ToolButton>}
    {(tasks.length>1||searching||onlyReview)&&<View style={s.actions}>
     {(delivered.length>0||onlyReview)&&<ToolButton colors={colors} onPress={()=>{
       setConfirm(undefined);filterReview(!onlyReview);
     }}>{onlyReview?"全部任务 · "+tasks.length+" 项":"待验收 · "+delivered.length+" 项"}</ToolButton>}
     <ToolButton colors={colors} onPress={()=>{search(!searching);changeQuery("");setConfirm(undefined);}}>
       {searching?"收起查找":"查找任务"}
     </ToolButton>
    </View>}
    {searching&&<QueryField colors={colors} label="搜索任务" placeholder="任务编号、状态或要求" autoFocus value={query}
     onChange={value=>{setConfirm(undefined);changeQuery(value);}}/>}
    {(onlyReview||!!query.trim())&&<Text accessibilityLiveRegion="polite" style={[s.title,{color:colors.text}]}>
     {onlyReview?"待验收":"全部任务"} · {query.trim()?"匹配 ":""}{visible.length} 项
    </Text>}
    <Text style={muted}>{!work?"等待会话同步":stale?"当前仅显示上次同步的任务":
      work.tasksLimited?"这里只列出最近的任务，请到电脑查看更多记录。":canReview?"验收前请核对交付内容和版本。":"此设备可查看任务，验收请在电脑上完成。"}</Text>
    {!!taskMessage&&<Text style={text} accessibilityLiveRegion="polite">{taskMessage}</Text>}
    {work&&!stale&&!visible.length&&<Text style={text}>{onlyReview&&!delivered.length?"当前列表没有待验收任务。":
      tasks.length?"当前列表没有匹配的任务。":"当前会话还没有任务。"}</Text>}
    {visible.map(({task,job,origin})=>{
     const checking=checkingTasks.includes(task.taskRef);
     const expanded=!!task.headId&&confirm===task.headId;
     const ready=canReview&&!disabled&&!stale&&!checking&&task.state==="delivered"&&task.canReview&&!!task.deliveryId;
     return <View key={task.taskRef} style={card}>
      <Text style={[s.title,{color:colors.text}]}>{taskLabel(task.state)}</Text>
      {!!origin&&<Text numberOfLines={3} style={text}>{origin}</Text>}
      <Text selectable style={muted}>任务 {task.taskRef.slice(-8).toUpperCase()} · 第 {task.revision} 版</Text>
      {checking&&<Text style={muted}>本次验收待核对，请勿重复提交。</Text>}
      {expanded&&ready&&task.deliveryId?<DeliveryReview key={task.headId} colors={colors} call={call}
        roomId={roomId} deliveryId={task.deliveryId} saving={saving}
        onCancel={()=>setConfirm(undefined)} onPass={()=>void review(task)}/>:<View style={s.actions}>
       {ready?<ToolButton colors={colors} disabled={saving} onPress={()=>{setTaskMessage("");setConfirm(task.headId);}}>核对交付</ToolButton>:
        task.deliveryId&&<ToolButton colors={colors} onPress={()=>onMessage(task.deliveryId!,"任务交付")}>查看答复</ToolButton>}
       {job&&<ToolButton colors={colors} onPress={()=>onWork(job.id)} disabled={disabled}>查看工作详情</ToolButton>}
      </View>}
      {canReview&&!stale&&!checking&&task.state==="delivered"&&!ready&&<Text style={muted}>
       {!task.canReview?"暂未具备验收条件，请核对交付凭据。":"请先查看完整交付，再到电脑验收。"}
      </Text>}
     </View>;
    })}
   </>}
   {section==="共享纪要"&&<>
    {!!notice&&<Text accessibilityLiveRegion="polite" style={text}>{notice}</Text>}
    {pending&&<ToolButton colors={colors} onPress={onPending}>去待办核对纪要</ToolButton>}
    {notes&&(!draft||conflict)&&<View style={card}>
     <Text style={muted}>第 {notes.revision} 版{notes.updatedAt?" · "+new Date(notes.updatedAt).toLocaleString("zh-CN"):""}</Text>
     <Text selectable style={text}>{notes.text||"暂无共享纪要，可在这里记录目标和共识。"}</Text>
     {notes.sourceMessageIds.map((id,index)=><ToolButton key={id} colors={colors} onPress={()=>onMessage(id,"纪要来源")}>{"查看来源消息 "+(index+1)}</ToolButton>)}
     {!draft&&<ToolButton colors={colors} disabled={disabled||!!error||pending||!draftReady} onPress={()=>{tell("");setDraft({roomId,text:notes.text,revision:notes.revision});}}>{draftReady?"编辑纪要":"读取草稿…"}</ToolButton>}
    </View>}
    {draftStatus==="failed"&&<Text accessibilityRole="alert" style={text}>本机草稿存储异常，请先复制保留并核对最新版本。</Text>}
    {draft&&<View style={card}>
     <Text style={muted}>{conflict?"上方是最新版，下方是你的草稿。可合并两版，核对后再保存。":
       pending?"上次保存待核对，新编辑的内容只保存在本机。":unavailable?"当前电脑无法同步纪要，可复制本机草稿到电脑。":"点击保存纪要后，成员可在后续协作中读取。"}</Text>
     {!!draft.sourceMessageId&&<>
      <Text style={muted} numberOfLines={2}>新增来源 · {originText(draft.sourceMessageId)||draft.sourceMessageId.slice(-8).toUpperCase()}</Text>
      <ToolButton colors={colors} disabled={saving} onPress={()=>setDraft({...draft,sourceMessageId:undefined})}>移除新增来源</ToolButton>
     </>}
     <TextInput multiline accessibilityLabel="纪要内容" placeholder="记录目标、共识与未决事项" placeholderTextColor={colors.muted}
      value={draft.text} editable={!saving} onChangeText={value=>setDraft({...draft,text:value})}
      style={[s.notes,{color:colors.text,borderColor:colors.line,backgroundColor:colors.bg,...(Platform.OS==="web"?{outlineColor:colors.green}:{})}]}/>
     <Text style={muted}>{draftStatus==="stored"?"已暂存到本机 · ":draftStatus==="saving"?"正在暂存 · ":""}
       {draft.text.length>8192?"已超出 "+(draft.text.length-8192)+" 个字符，请缩短后保存。":draft.text.length+" / 8192"}</Text>
     <View style={s.actions}>
      {conflict&&notes?<ToolButton colors={colors} disabled={saving||disabled||reading||!!error} onPress={()=>{
        setDraft({...draft,revision:notes.revision,text:combineNoteDraft(notes.text,draft.text)});
        tell("已合并为草稿，请核对并删除重复内容。尚未保存。");
        scroll.current?.scrollTo({y:0});
      }}>合并到草稿</ToolButton>:
       <ToolButton colors={colors} onPress={()=>void save()} disabled={!notes||!!error||pending||saving||disabled||!draft.text.trim()||draft.text.length>8192||
        (draft.text===notes.text&&(!draft.sourceMessageId||notes.sourceMessageIds.includes(draft.sourceMessageId)))}>
        {saving?"保存中…":"保存纪要"}
       </ToolButton>}
      <ToolButton colors={colors} disabled={saving||!draft.text} onPress={()=>void Clipboard.setStringAsync(draft.text)
        .then(ok=>tell(ok?"草稿已复制":"未能复制，请手动选择文字。"),()=>tell("未能复制，请手动选择文字。"))}>复制草稿</ToolButton>
      <ToolButton colors={colors} disabled={saving} onPress={discard}>放弃编辑</ToolButton>
     </View>
    </View>}
   </>}
   {section==="共享纪要"&&notes&&notes.revision>1&&!draft&&<NoteHistory key={notes.revision} colors={colors} roomId={roomId} call={call} disabled={disabled}/>}
   {section==="置顶"&&view&&<>
    {!pins.length&&<Text style={muted}>还没有置顶消息。点消息旁的头像，可在两端置顶重要消息。</Text>}
    {pins.map(pin=><TouchButton key={pin.messageId} accessibilityRole="button" style={card}
     onPress={()=>onMessage(pin.messageId,"置顶消息")}>
     <Text numberOfLines={4} style={text}>{originText(pin.messageId)||"打开原消息"}</Text>
     <Text style={muted}>{new Date(pin.updatedAt).toLocaleString("zh-CN")} · 定位到会话 ›</Text>
    </TouchButton>)}
   </>}
   {section==="成员"&&view&&<>
    <Text style={[s.title,{color:colors.text}]}>会话成员</Text>
    {view.memberIds.map(id=><View style={card} key={id}><Text style={text}>{person(id)}</Text></View>)}
    <Text style={[s.title,{color:colors.text}]}>资料库</Text>
    <Text style={muted}>{view.library.length?"导入和打开本机资料请在电脑完成。":"暂无已导入的资料。"}</Text>
    {view.library.map((file,index)=><View key={index} style={card}>
     <Text style={text}>{file.name}</Text><Text style={muted}>{(file.bytes/1024).toFixed(1)} KB</Text>
    </View>)}
   </>}
   {(!unavailable||section==="任务")&&<ToolButton colors={colors} onPress={()=>{onRefresh();if(!unavailable)void refresh();}} disabled={saving||reading||disabled}>
    {unavailable?"刷新任务":"刷新会话详情"}
   </ToolButton>}
   {unavailable&&section==="任务"&&<Text style={muted}>共享纪要、置顶消息和成员资料请在电脑上查看。</Text>}
  </ScrollView>
 </KeyboardAvoidingView>;
}

export function MessageActions({colors,call,mutate,disabled,message,author,draftReady,onReply,onWork,onMark,pending,onPending,onNote,hasDraft,notesReady}:ToolProps&{
 message:any;author:string;draftReady:boolean;onReply:()=>void;onWork?:()=>void;
 onMark:(mark:MessageMark)=>void;pending:boolean;onPending:()=>void;
 onNote:(draft:NoteDraft)=>void;hasDraft:boolean;notesReady:boolean;
}){
 const {roomId,messageId}=message;
 const {view,refresh,error,unavailable,reading}=useDetails(roomId,call,disabled);
 const content=messageDisplayText(message);
 const mark=view?.messageState.find(row=>row.messageId===messageId);
 const [busy,working]=useState(false),[notice,report]=useState("");
 const locked=busy||pending||disabled||!view||reading||!!error;
 const guard=useRef(false),live=useRef(true);
 useEffect(()=>{live.current=true;return ()=>{live.current=false;};},[]);
 async function change(emoji?:string){
  if(locked||guard.current)return;
  guard.current=true;working(true);report("");
  const value=emoji?!mark?.reactions?.includes(emoji):!mark?.pinned;
  try{
   const result=await mutate("messages.organize",{roomId,messageId,expectedUpdate:mark?.updatedAt??null,
    action:emoji?"react":"pin",...(emoji?{emoji}:{}),value});
   if(!live.current)return;
   onMark(result.mark);
   report(emoji?(value?"已回应":"已取消回应"):(value?"已置顶，可在会话详情查看":"已取消置顶"));
  }catch(reason){if(live.current)report(explain(reason));}
  finally{
   if(live.current){await refresh();working(false);}
   guard.current=false;
  }
 }
 return <ScrollView contentContainerStyle={s.page}>
  <View style={[s.card,{backgroundColor:colors.panel,borderColor:colors.line}]}>
   <Text style={[s.hint,{color:colors.muted}]}>{author}{message.createdAt?" · "+new Date(message.createdAt).toLocaleString("zh-CN"):""}</Text>
   <Text selectable numberOfLines={4} style={[s.body,{color:colors.text}]}>{content||"附件消息"}</Text>
  </View>
  <View style={s.actions}>
   <ToolButton colors={colors} onPress={onReply} disabled={!draftReady}>回复</ToolButton>
   <ToolButton colors={colors} disabled={!content} onPress={()=>void Clipboard.setStringAsync(content)
    .then(ok=>report(ok?"已复制":"复制失败，请手动选择文字。"),()=>report("复制失败，请手动选择文字。"))}>复制</ToolButton>
   {onWork&&<ToolButton colors={colors} onPress={onWork} disabled={disabled}>工作详情</ToolButton>}
   {!unavailable&&message.sender?.kind==="user"&&!!content&&<ToolButton colors={colors} disabled={locked||!notesReady} onPress={()=>{
    if(view)onNote({roomId,revision:view.notes.revision,text:combineNoteDraft(view.notes.text,content),sourceMessageId:messageId});
   }}>{hasDraft?"继续编辑纪要":"记入纪要"}</ToolButton>}
  </View>
  {pending&&<ToolButton colors={colors} onPress={onPending}>去待办核对消息标记</ToolButton>}
  {!!notice&&<Text accessibilityLiveRegion="polite" style={[s.hint,{color:colors.text}]}>{notice}</Text>}
  {disabled||error||!view?<Text style={[s.body,{color:colors.muted}]}>{unavailable?
   (message.sender?.kind==="user"?"可在电脑上置顶这条消息或将它用作共享纪要来源。":"可在电脑上置顶这条消息或添加表情。"):
   disabled?"联网后可置顶或回应。":error||"正在读取标记…"}</Text>:<>
   <ToolButton colors={colors} onPress={()=>void change()} disabled={locked}>{mark?.pinned?"取消置顶消息":"置顶消息"}</ToolButton>
   <Text style={[s.hint,{color:colors.muted}]}>回应 · 再点一次可取消</Text>
   <View style={[s.actions,{gap:4}]}>
    {messageReactions.map(emoji=>{
     const checked=!!mark?.reactions.includes(emoji);
     return <TouchButton key={emoji} accessibilityRole="button" accessibilityLabel={(checked?"取消回应":"回应")+emoji}
       accessibilityState={{selected:checked,disabled:locked}} disabled={locked} onPress={()=>void change(emoji)}
       style={[s.emoji,{borderColor:checked?colors.green:colors.line,backgroundColor:checked?colors.user:colors.panel}]}>
      <Text style={{fontSize:22,color:colors.text}}>{emoji}</Text>
     </TouchButton>;
    })}
   </View>
  </>}
  {!!error&&!unavailable&&<ToolButton colors={colors} onPress={()=>void refresh()} disabled={disabled||reading}>刷新消息标记</ToolButton>}
 </ScrollView>;
}

const s=StyleSheet.create({
 page:{padding:16,gap:12,paddingBottom:40},
 card:{padding:14,borderRadius:16,gap:9,borderWidth:StyleSheet.hairlineWidth},
 title:{fontSize:16,fontWeight:"600"},
 body:{fontSize:15,lineHeight:22},
 hint:{fontSize:13,lineHeight:20},
 actions:{flexDirection:"row",alignItems:"center",flexWrap:"wrap",gap:8},
 emoji:{minWidth:44,minHeight:46,borderWidth:1,borderRadius:14,alignItems:"center",justifyContent:"center"},
 notes:{borderWidth:1,minHeight:120,maxHeight:240,textAlignVertical:"top",padding:10,borderRadius:12,fontSize:16,lineHeight:22},
});
