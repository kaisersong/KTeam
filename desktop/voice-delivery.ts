import {createHash} from 'node:crypto';
import {dangerousVoiceControl} from '../src/protocol/voice-control.js';
import {reviseDictation,spokenMessage} from '../src/service/spoken-message.js';
import {conversationView,conversationComposer,type ConversationChoice} from './voice-conversation.js';

type Node=Record<string,unknown>;
type Site=NonNullable<ReturnType<typeof conversationComposer>>;
type Frame=Site['editor'];
const digest=(data:unknown)=>createHash('sha256').update(JSON.stringify(data)).digest('hex');
const same=(a:Frame,b:Frame)=>a.x===b.x&&a.y===b.y&&a.w===b.w&&a.h===b.h;
const plain=(n:Node)=>!n.is_password&&!n.sensitive&&!n.hidden&&!n.occluded&&!n.offscreen&&n.visible!==false&&
 !n.url&&!n.href&&!n.link_url&&!n.is_secure;
const utterance=(s:string)=>s.normalize('NFKC').trim().replace(/[。.!！]+$/u,'').trim();
export function explicitSend(text:string){
 return /^(?:发送|确认发送|发送这条消息|确认发送这条消息|send(?: this message)?)$/iu.test(utterance(text));
}

// A second utterance can revise only the last verified draft. Never
// search-and-replace a name or an arbitrary active editor.
export function correctDraft(before:string,reply:string){
 const line=utterance(reply);
 if(!line||/[？?\r\n]/u.test(line)||dangerousVoiceControl.test(line))return;
 const replace=/^(?:不对[, ]*)?把[「“]?([^」”]{1,64}?)[」”]?改(?:成|为)[「“]?([^」”]{1,160})[」”]?$/u.exec(line);
 const full=/^(?:不对[, ]*)?(?:整句|全文|正文|内容)(?:改成|改为|换成)[, :]*(.+)$/u.exec(line);
 let next:string;
 if(replace){
  const [,old,value]=replace;
  if(before.indexOf(old!)<0||before.indexOf(old!)!==before.lastIndexOf(old!))return;
  next=before.replace(old!,()=>value!);
 }else if(full)next=full[1]!;
 else{
  const time=/^(?:(?:不对|说错了)[, ]*)?改(?:成|为)([^,。 ]+)$/u.exec(line);
  if(!time)return;
  const suffix=before.match(/[。.!！]+$/u)?.[0]??'';
  const text=before.slice(0,before.length-suffix.length)+'，不对，改成'+time[1]+suffix;
  next=reviseDictation(text);
  if(next===text)return;
 }
 return next!==before&&spokenMessage('发消息说'+next)?.text===next?next:undefined;
}
export const correctionRequested=(text:string)=>/^(?:不对|说错了|把.+改[为成]|(?:整句|正文|全文|内容)?改[为成]|(?:整句|正文|全文|内容)换成)/u.test(text.trim());

export type DraftStamp={recipient:string;history:string;copies:number;button:string;tail?:string[];outgoing?:boolean};
export type DraftFollowup={name:string;text:string;stamp:DraftStamp;choice?:ConversationChoice};
const captions=(n:Node)=>[n.label,n.value,n.title,n.description,n.help,n.value_description,n.status,n.identifier]
 .filter((v):v is string=>typeof v==='string'&&!!v).map(v=>v.normalize('NFKC').trim());
const attachment=(n:Node)=>!!(n.filename||n.file_url||n.attachment||n.is_attachment||n.attachment_count||
 Array.isArray(n.attachments)&&n.attachments.length||/AX(?:Attachment|File|FileUpload)/u.test(String(n.role)));
const uncertain=/发(?:送|出)失败|发送中|正在发送|等待发送|待发(?:送)?|未发送|未发出|未送达|未投递|无法发送|发送(?:超时|错误|异常|不成功)|重试|重发|重新发送|再次发送|投递失败|send(?:ing)? failed|failed to (?:send|deliver)|not (?:sent|delivered)|undelivered|could not send|try again|\b(?:retry|resend|sending|pending|failed)\b/iu;
// macOS appends the system menu after the window, sometimes followed by
// individual status items without a parent. They are not message rows.
// Accept only a flat, closed menu wholly outside the content window.
function menuTail(nodes:Node[],start:number){
 const valid=(b:Frame|undefined):b is Frame=>!!b&&[b.x,b.y,b.w,b.h,b.x+b.w,b.y+b.h].every(Number.isFinite)&&b.w>0&&b.h>0;
 const win=nodes[0]!.frame as Frame,menu=nodes[start]!.frame as Frame;
 if(!valid(win)||!valid(menu)||menu.y+menu.h>win.y||nodes.length-start>128)return false;
 for(let i=start;i<nodes.length;i++){
  const n=nodes[i],b=n?.frame as Frame;
  if(!n||n.element_index!==i||!valid(b)||!plain(n)||attachment(n)||n.selected===true||n.expanded===true||
     !Array.isArray(n.actions)||n.actions.some(a=>!['AXCancel','AXPress','AXPick'].includes(a)))return false;
  if(i===start){
   if(n.role!=='AXMenuBar'||n.depth!==0||n.parent_index!=null)return false;
   continue;
  }
  if(n.role!=='AXMenuBarItem'||n.depth!==1||b.x<menu.x||b.y<menu.y||
     b.x+b.w>menu.x+menu.w||b.y+b.h>menu.y+menu.h)return false;
  if(n.parent_index!==start&&(n.parent_index!=null||n.subrole!=='AXMenuExtra'))return false;
 }
 return true;
}

// A delivery stamp is valid only for a complete, bounded AX tree. Use the
// same canonical indices as conversationComposer. Never infer parentage
// from proximity or silently skip an out-of-order child.
function indexEvidence(nodes:Node[]){
 if(!nodes.length||nodes.length>2000)return;
 const children=new Map<unknown,Node[]>(),depth:number[]=[];
 for(const [i,n] of nodes.entries()){
  if(!n||n.element_index!==i||typeof n.role!=='string')return;
  const parent=n.parent_index;
  if(i===0){
   if(n.role!=='AXWindow'||parent!=null)return;
   depth.push(0);continue;
  }
  if(n.role==='AXMenuBar'){
   if(!menuTail(nodes,i))return;
   break;
  }
  if(n.role==='AXWindow'||typeof parent!=='number'||!Number.isSafeInteger(parent)||parent<0||parent>=i||depth[parent]!>=64)return;
  depth.push(depth[parent]!+1);
  const group=children.get(parent)??[];
  group.push(n);children.set(parent,group);
 }
 return (root:Node)=>{
  const rows=[...(children.get(root.element_index)??[])];
  for(const n of rows)rows.push(...(children.get(n.element_index)??[]));
  return rows;
 };
}
export function draftEvidence(nodes:Node[],site:Site,snapshot:string,text:string,choice?:ConversationChoice,after=false){
 const descendants=indexEvidence(nodes);
 if(!descendants||!text)return;
 const fields=nodes.filter(n=>n.role==='AXTextArea'&&n.element_token===site.token);
 const field=fields[0];
 if(!field||fields.length!==1||!plain(field)||field.enabled!==true||attachment(field)||
    site.token!==snapshot+':'+field.element_index||!field.frame||!same(field.frame as Frame,site.editor)||
    (field.value??'')!==(after?'':text)||descendants(field).some(n=>n.parent_index!==field.element_index||
     n.role!=='AXStaticText'||!plain(n)||attachment(n)||[n.label,n.value,n.title].some(v=>v&&(after||v!==text))))return;
 const peers=nodes.filter(n=>n.parent_index===field.parent_index);
 const e=site.editor;
 const bodies=peers.filter(n=>{
  const b=n.frame as Frame|undefined;
  return n.role==='AXGroup'&&b&&b.h>=e.h&&e.y-b.y-b.h>=-1&&e.y-b.y-b.h<=e.h&&
   Math.abs(b.x-e.x)<=e.w/20&&Math.abs(b.w-e.w)<=e.w/10;
 });
 const body=bodies[0];
 if(!body||bodies.length!==1||!plain(body))return;
 // Only the editor, its plain text and a compact tools strip may
 // occupy the gap between the message list and the send button.
 const region=body.frame as Frame;
 const top=region.y+region.h;
 const buttons=peers.filter(n=>{
  const b=n.frame as Frame|undefined;
  return n.role==='AXButton'&&b&&b.y>=e.y+e.h-1&&b.y<=e.y+e.h+b.h&&b.x>=e.x+e.w/2&&b.x+b.w<=e.x+e.w+1&&
   [n.label,n.title].some(v=>typeof v==='string'&&/^(?:发送|發送|send)$/iu.test(v));
 });
 const sendSite=buttons[0];
 const bar=sendSite?.frame as Frame|undefined;
 if(!sendSite||buttons.length!==1||!bar||!Number.isFinite(bar.y+bar.h)||bar.h<=0||site.send&&!same(bar,site.send))return;
 const bottom=bar.y+bar.h;
 if(nodes.some(n=>{
  if(!attachment(n))return false;
  const b=n.frame as Frame|undefined;
  return !b||!Number.isFinite(b.x+b.w+b.y+b.h)||b.h<=0||b.w<=0||
   b.y+b.h>top&&b.y<bottom&&b.x+b.w>e.x&&b.x<e.x+e.w;
 }))return;
 let strips=0;
 for(const peer of peers){
  if(peer===field||peer===body||peer===sendSite)continue;
  const b=peer.frame as Frame|undefined;
  if(!b||b.y+b.h<=top||b.y>=bottom||b.x+b.w<=e.x||b.x>=e.x+e.w)continue;
  if(peer.role==='AXWebArea'&&b.x<=region.x&&b.y<=region.y&&b.x+b.w>=region.x+region.w&&b.y+b.h>=e.y+e.h)continue;
  if(peer.role!=='AXList'||++strips>1||b.y<top||b.y+b.h>e.y||b.h>e.h||peer.value||!plain(peer))return;
  for(const n of descendants(peer)){
   const box=n.frame as Frame|undefined;
   if(!box||box.h>b.h||box.w>b.h*2||box.y<b.y||box.y+box.h>e.y||
      !['AXLink','AXStaticText','AXButton','AXImage'].includes(String(n.role))||
      n.is_password||n.sensitive||attachment(n)||
      [n.label,n.title,n.description,n.value].some(v=>typeof v==='string'&&
       /移除|取消上传|待发|预览附件|remove|discard|pending|^file:|[.][a-z0-9]{2,5}$/iu.test(v)))return;
  }
 }
 if(attachment(sendSite)||descendants(sendSite).some(attachment))return;
 const view=conversationView(nodes,site.name);
 if(!choice||choice.key.startsWith('active:')){
  if(view.target.status!=='unique'||!view.candidate||!same(view.candidate,site.title))return;
 }
 const target=view.target;
 const row=target.status==='unique'?nodes.find(n=>n.element_token===target.token):undefined;
 const entries=nodes.filter(n=>n.parent_index===body.element_index&&n.role==='AXStaticText'&&typeof n.value==='string'&&n.value);
 if(!choice&&row?.selected!==true&&!entries.some(n=>n.value!==site.name))return;
 const copies=entries.filter(n=>n.value===text&&n.label===text&&plain(n)).length;
 const recipient=digest([site.name,site.title,e,field.identifier,choice,row?.identifier,row?.selected]);
 const rows=descendants(body);
 const history=digest(rows.map(n=>[n.role,n.value,captions(n)]));
 const tail=entries.slice(-12).map(n=>digest(n.value));
 const literal=text.normalize('NFKC').trim();
 // Descendant captions are vetoes only. A nested copy already present
 // before the click must not count as new if the UI later flattens it.
 const ambiguous=[body,...rows].some(n=>captions(n).some(value=>{
  if(after&&uncertain.test(value.replace(/發/gu,'发').replace(/敗/gu,'败').replace(/試/gu,'试').replace(/達/gu,'达')))return true;
  if(value!==literal)return false;
  return n.parent_index!==body.element_index||n.role!=='AXStaticText'||n.label!==text||n.value!==text||!plain(n)||attachment(n);
 }));
 if(after){
  const last=entries.at(-1),box=last?.frame as Frame|undefined;
  const outgoing=!ambiguous&&!!last&&!!box&&box.w>0&&box.h>0&&plain(last)&&last.value===text&&last.label===text&&
   box.x+box.w>region.x+region.w*0.65&&box.x+box.w<=region.x+region.w&&
   box.x>=region.x&&box.x+box.w/2>region.x+region.w/2&&box.y>=region.y&&box.y+box.h<=top;
  return {stamp:{recipient,history,copies,button:'',tail,outgoing},button:undefined};
 }
 if(!site.send||ambiguous)return;
 const send=sendSite;
 if(!plain(send)||send.enabled!==true||
    !Array.isArray(send.actions)||!send.actions.includes('AXPress')||
    !Number.isSafeInteger(send.element_index)||send.element_token!==snapshot+':'+send.element_index||
    nodes.filter(n=>n.element_token===send.element_token).length!==1||
    [send.help,send.description,send.title,send.label].some(v=>typeof v==='string'&&
     dangerousVoiceControl.test(v.replace(/发送|發送|\bsend\b/giu,''))))return;
 return {stamp:{recipient,history,copies,tail,button:digest([site.send,send.identifier,send.label,send.title,
  choice??(view.target.status==='unique'?view.target.key:undefined)])},button:send.element_token as string};
}
export function sameDraft(a:DraftStamp,b:DraftStamp){
 return !!a.button&&a.button===b.button&&a.recipient===b.recipient&&a.history===b.history&&a.copies===b.copies;
}
export function sentEvidence(before:DraftStamp,after:DraftStamp){
 if(!before.button||after.button||before.recipient!==after.recipient||before.history===after.history||
    after.copies!==before.copies+1||!after.outgoing||!before.tail||!after.tail)return false;
 // One new message can insert a timestamp or sender label. The old
 // suffix must still be present, in order, immediately before that block.
 const old=before.tail.slice(-6),prior=after.tail.slice(0,-1);
 if(!old.length)return !prior.length;
 for(let i=0;i<=2;i++){
  const start=prior.length-old.length-i;
  if(start>=0&&old.every((value,j)=>value===prior[start+j]))return true;
 }
 return false;
}
