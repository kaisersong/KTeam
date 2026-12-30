import {createHash} from 'node:crypto';
import {z} from 'zod';
import type {AssistNoteItem} from '../protocol/assist-write.js';
import type {Upstreams} from '../adapters/upstream.js';
import {KTeamError} from '../errors.js';
import type {ConversationService} from './conversation.js';
import {originalMessage} from './room-reads.js';
import type {TeamStore} from './team-store.js';

const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const prefix=(roomId?:string)=>'business-followup:'+(roomId?hash(roomId)+':':'');
const key=(roomId:string,messageId:string)=>prefix(roomId)+hash(messageId);

const plan=z.object({title:z.string().min(1).max(240)});
const action=z.discriminatedUnion('kind',[
 z.object({kind:z.literal('create'),plans:z.array(plan).min(1).max(6)}),
 z.object({kind:z.literal('add'),plan}),
 z.object({kind:z.enum(['stop','resume'])}),
 z.object({kind:z.literal('update'),index:z.number().int().nonnegative(),
  change:z.object({kind:z.enum(['note','plan','accept','correct','close','decide','take','report','reconcile']),plan:plan.optional(),text:z.string().optional()})})
]);
const events=z.array(z.object({action,at:z.number().finite()})).min(1).max(256);
export type NoteRecord=AssistNoteItem&{id:string;events:z.infer<typeof events>};
const unavailable=()=>new KTeamError('followup_source_unavailable',403);

// Only existing private targets can receive a note. Keep the original event stream intact.
function project(row:any):NoteRecord|undefined{
 const parsed=events.safeParse(row.events);
 if(!parsed.success||parsed.data.length!==row.revision||parsed.data[0]?.action.kind!=='create')return;
 const outcomes:AssistNoteItem['outcomes']=[];
 let stopped=false;
 for(const {action:a} of parsed.data){
  if(a.kind==='create'||a.kind==='add'){
   for(const plan of a.kind==='create'?a.plans:[a.plan])outcomes.push({plan,allowed:['note']});
  }else if(a.kind==='update'){
   const target=outcomes[a.index];
   if(!target)return;
   if(a.change.kind==='close'||a.change.kind==='accept')target.closed=true;
   if(a.change.kind==='correct')target.closed=false;
   if(a.change.kind==='plan'){
    if(!a.change.plan)return;
    target.plan=a.change.plan;
   }
  }else stopped=a.kind==='stop';
 }
 const {id,roomId,messageId,revision}=row;
 return {id,roomId,messageId,revision,events:row.events,stopped,outcomes};
}
export class AssistNoteRecords{
 constructor(private conversations:ConversationService,private upstream:Upstreams,private store:TeamStore){}
 private async owner(roomId:string){
  const snapshot=await this.conversations.scope(roomId),settings=this.store.settings(roomId);
  const room=snapshot.room as any,active=(snapshot.members as any[]).filter(member=>member.status==='active');
  const people=active.filter(member=>member.subject?.kind==='user');
  if(!settings||settings.kind!=='direct'||settings.delivery==='external-agent'||
     this.store.state('deleted-conversation:'+roomId)||room.roomId!==roomId||room.sharedWorkspaceId||
     people.length!==1||people[0].role!=='owner'||people[0].subject.userId!=='user.local')throw unavailable();
  const bot=this.store.state<{members:{botId:string}[]}>('conversation:'+roomId)?.members?.[0];
  if(!bot||active.length!==2||!active.some(member=>member.subject?.logicalAgentId===bot.botId))throw unavailable();
 }
 private async anchor(roomId:string,messageId:string){
  const source=await originalMessage(this.upstream,roomId,messageId);
  if(!source||source.roomId!==roomId||source.messageId!==messageId||
    !(source.sender?.kind==='user'&&source.sender.userId==='user.local'||source.sender?.kind==='agent'&&source.sender.logicalAgentId)||
    ['aimp_event','bot_private_message','bot_question_answer','bot_introduction'].includes(source.sourceRef?.kind)||
    typeof source.text!=='string'||!source.text.trim())throw unavailable();
  return hash([roomId,messageId,source.roomSequence,source.sender.kind,source.sender.userId,
   source.sender.logicalAgentId,source.sourceRef?.kind,source.text]);
 }
 isCurrent(item:NoteRecord){
  return item.id===key(item.roomId,item.messageId)&&this.store.operation(item.id)?.revision===item.revision;
 }
 async list(roomId:string,only?:Set<string>){
  await this.owner(roomId);
  const records=only?[...only].map(id=>this.store.operation(key(roomId,id))):this.store.operationsWithPrefix(prefix(roomId));
  const items:NoteRecord[]=[];
  for(const row of records){
   if(row?.roomId!==roomId||typeof row.messageId!=='string'||row.id!==key(roomId,row.messageId))continue;
   const digest=await this.anchor(roomId,row.messageId).catch(()=>undefined);
   if(!digest||row.sourceHash!==digest)continue;
   const item=project(row);
   if(item)items.push(item);
  }
  await this.owner(roomId);
  return {items:items.filter(item=>this.isCurrent(item))};
 }
 async append(input:{roomId:string;messageId:string;expectedRevision:number;index:number;text:string},beforeCommit:(item:NoteRecord)=>void){
  const {roomId,messageId,index,expectedRevision,text}=input;
  const {items:[item]}=await this.list(roomId,new Set([messageId]));
  this.store.transaction(()=>{
   if(!item||item.revision!==expectedRevision||!this.isCurrent(item))throw new KTeamError('followup_conflict',409);
   const row=this.store.operation(item.id);
   const event={action:{kind:'update',index,change:{kind:'note',text}},at:Date.now()};
   const saved={...row,revision:expectedRevision+1,events:[...row.events,event]};
   const view=project(saved);
   if(!view||view.stopped||!view.outcomes[index]||view.outcomes[index].closed)throw unavailable();
   this.store.saveOperation(saved,expectedRevision);
   beforeCommit(view);
  });
 }
}
