import {isVoiceConfirmation,isVoiceStop,spokenBody} from '../src/protocol/voice-utterance.js';
import {dangerousVoiceControl} from '../src/protocol/voice-control.js';
import {spokenApplication} from '../src/service/spoken-application.js';
import {spokenConversation} from '../src/service/spoken-conversation.js';
import {narrationOnly,visualOperationRequested} from '../src/service/spoken-navigation.js';
import {reviseDictation,spokenMessage} from '../src/service/spoken-message.js';
import type {ConversationChoice,ConversationOffer} from './voice-conversation.js';

// Kept only in the foreground controller. Neither an accessibility token nor
// a model conversation or a previous authorization travels with this goal.
export type Dialogue={
 name:string; text?:string; readOnly?:true; choice?:ConversationChoice; offer?:ConversationOffer;
};
type Pending=Dialogue&{windowKey:string;sequence:number;until:number;accepted:boolean};
type Reply={goal:Dialogue;until:number}|{hint:string};
const numbers=['零','一','二','三','四','五','六','七','八','九'];
const ordinal=/^(?:选(?:择)?|就)?(?:第)?([1-9一二三四五六七八九两])(?:号|个|条|行)?(?:那个|这个)?$/u;
const normalize=(s:string)=>spokenBody(s).replace(/\s+/gu,'').toLowerCase();
const refusal='没有匹配到唯一的选项，未操作。请重新说出要打开的会话。';

export function describeOffer(offer:ConversationOffer){
 const labels=offer.options.map(row=>String(row.number)+(row.group?' '+row.group:'')).join('，');
 if(offer.key.startsWith('panel:'))return '有同名会话，请在搜索结果中点选。'+labels;
 return '有同名会话，请说编号或分组。'+labels;
}

export class VoiceDialogue{
 private pending?:Pending;
 private expiry?:NodeJS.Timeout;
 private invalidated?:number;
 invalidate(){
  if(this.pending?.accepted)this.invalidated=this.pending.sequence+1;
  clearTimeout(this.expiry);
  this.pending=undefined;
 }
 bind(windowKey?:string){
  if(this.pending&&this.pending.windowKey!==windowKey)this.invalidate();
 }
 constructor(private readonly now=()=>performance.now()){}
 clear(){this.invalidate();this.invalidated=undefined;}
 get waiting(){return !!this.pending&&this.pending.until>this.now();}
 stage(goal:Dialogue,windowKey:string,sequence:number,until?:number){
  this.clear();
  const expires=until??this.now()+20000;
  this.pending={...goal,windowKey,sequence,accepted:false,until:expires};
  this.expiry=setTimeout(()=>this.invalidate(),Math.max(0,expires-this.now())).unref();
 }
 accept(sequence:number){
  if(this.pending?.sequence===sequence)this.pending.accepted=true;
 }
 // Every final spends the pending question, including a new unrelated command.
 take(speech:string,windowKey:string|undefined,sequence:number):Reply|undefined{
  const p=this.pending,stale=this.invalidated===sequence;
  this.clear();
  if(!p?.accepted||sequence!==p.sequence+1){
   if(stale&&/^(?:选|第|正文|内容是|就说|[一二两三四五六七八九1-9]|.{1,10}那个)/u.test(speech))return {hint:'之前的选择已失效，请重新说出目标会话。'};
   return;
  }
  const label=normalize(speech);
  if(isVoiceStop(speech)||/^(?:不用了|算了|先别|别发|取消|说错|撤销|暂时别|暂停|停一下|不发|先不|别写)/u.test(label))return {hint:'已取消，未写入或发送。'};
  if(/^(?:现在)?(?:请|帮我|麻烦)?(?:打开|启动|查看|切到|切换|切回|点按|点击|输入|滚动|展开|收起|搜索|关闭|复制|选择全部|粘贴|查找|删除|改为|改成|你能|怎么|为什么|什么|哪里)/u.test(label)
    ||spokenMessage(speech)||spokenApplication(speech)||spokenConversation(speech))return;
  if(!windowKey||p.windowKey!==windowKey||p.until<=this.now())
   return {hint:'窗口已变化或选择已过期，请重新说出目标会话。'};
  const {offer,name,text,readOnly,choice}=p;
  if(offer){
   // A passive label can explain ambiguity, but is never an action target.
   if(offer.key.startsWith('panel:'))return {hint:'无法核对可点击的会话，请手动点选后再说。未写入或发送。'};
   if(/[？?]/u.test(speech))return {hint:refusal};
   const digit=ordinal.exec(label)?.[1];
   const group=label.replace(/^(?:选(?:择)?|就)/u,'').replace(/(?:里|里的|中的|的)?(?:那个|这个)$/u,'');
   const n=digit==='两'?2:digit?Number(digit)||numbers.indexOf(digit):0;
   const hits=offer.options.filter(o=>n?o.number===n:o.group&&normalize(o.group)===group);
   if(hits.length!==1)return {hint:refusal};
   return {until:p.until,goal:{name,text,readOnly,choice:{key:offer.key,number:hits[0]!.number}}};
  }
  // A naked acknowledgement, a question, a numbered choice or an action
  // must not be turned into a message body after a pause.
  const explicit=/^(?:正文(?:是|为)?|内容(?:是|为)?|就说|说(?!错|明|法|话))[，,：:\s]*/u;
  const revised=reviseDictation(speech);
  if(!explicit.test(speech)&&(narrationOnly(revised)||visualOperationRequested(revised)||
      /[？?]/u.test(speech)||/(?:吗|呢)$/u.test(label)||ordinal.test(label)||isVoiceConfirmation(speech)||
      dangerousVoiceControl.test(label)||/^(?:谢谢|不|算|等|别|没事|再来|下一个|第|那个|这个|选|继续|好[的吧了])/u.test(label)))
   return {hint:'未写入。请重新说出收件人和正文。'};
  const body=spokenMessage('发消息说'+revised.replace(explicit,''))?.text;
  if(!body)return {hint:'未能确认正文，未写入或发送。'};
  return {until:p.until,goal:{name,text:body,choice}};
 }
}
