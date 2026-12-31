import {calendarStartTime,messageCalendarDate} from './assistant-calendar-context.js';
import type {CommunicationContext} from '../ontology/communication.js';
import {isDailyDirectChats} from '../protocol/assistant-daily-types.js';
import type {DailyItem,DailyMessageAttention,MessageReview} from '../protocol/assistant-daily-types.js';

export type ModelAdvice={
 engine:'kim';importance:number;urgency:number;attention:number;todo:number;threshold:number;category:string;
}|{engine:'jev';choice:'immediate'|'action'|'question'|'information'};
const suggestMeeting=/(?:是不是可以|是否(?:可以|方便)|可不可以|能不能|要不(?:要|然)?|方不方便|方便的话|能否|可否|不如)/u;
const meetingAction=/(?:开(?:一?[个次场])?(?:短会|会(?!议室|员))|碰个头|(?:远程|视频|线上|电话)会议(?!室)|(?:线上|视频|电话)(?:聊聊|聊一下|沟通)|约(?:个?时间|半小时|一小时|[一二三四五六七八九十两0-9]+分钟))/u;

export function isMeetingProposal(text:string){
 return text.split(/[。！？!?；;]/u).some(clause=>{
  const request=suggestMeeting.exec(clause);
  if(request&&meetingAction.test(clause.slice(request.index+request[0].length)))return true;
  const action=meetingAction.exec(clause);
  return !!action&&(/^[^，,]{0,8}(?:方便吗|可以吗|行吗|好吗)/u.test(clause.slice(action.index+action[0].length))||
   /(?:能|可以|方便|有空).{0,8}$/u.test(clause.slice(0,action.index))&&/^[^，,]{0,6}[吗么]/u.test(clause.slice(action.index+action[0].length)));
 });
}
const inform=/仅供|仅作|供.{0,4}参考|请(?:大家|各位)?(?:知悉|悉知|查收|周知|阅知)|不(?:用|必|需要)(?:你|您)?回复|无需回复|自愿参加|如有(?:疑问|问题)|感兴趣的/u;
const asks=/麻烦|请(?:你|您)?(?:帮|看|给|发|提供|安排|处理|确认|审批|决定|回复|反馈|核实|协调|补|选|提交|决定)|需要(?:你|您)|帮我|能否|可否|能不能|行不行|是否可以|方不方便|可以.{0,6}吗/u;
const blocker=/(?:在等|等着|就等|等)(?:你|您).{0,8}(?:确认|决定|回复|拍板|审批)|阻塞|卡住|卡在|无法继续|没法继续|线上故障|生产故障|停服|紧急|急需|尽快|马上|立刻|现在就/u;
const deescalated=/不着急|不急|有空再|方便时|不赶时间|非紧急|不紧急|不用急|无需加急/u;
const solved=/已(?:经)?(?:解决|恢复|解除|完成|排除)|不再(?:影响|阻塞)|没有(?:影响|阻塞)|解除(?:了)?阻塞/u;
const near=/(?:今天|今日|今晚|中午|下午|上午|下班|会前|本日|当日|[一二三四五六七八九十两]+点半?|\d{1,2}[:：点]\d{0,2}分?)(?:之?前|内|截止|到期)|(?:最迟|最晚|截止|务必|需要在).{0,6}(?:今天|今日|今晚|下班|\d{1,2}[:：点])|\d{1,2}(?:分钟|小时)内/u;
const later=/明天|明早|明晚|后天|下周|下个月|下星期/u;
const decision=/请.{0,10}(?:审批|签字|拍板|决定|给.{0,2}意见)|(?:需要|等|由)(?:你|您).{0,8}(?:定|批|确认)|(?:审批|签字|拍板|决策|定夺|能否通过|选哪个|怎么选)/u;
const ack=/请(?:你|您|大家)?(?:在群里)?回复[「“”'"]?收到|请确认收到/u;
const additionalAction=/并(?:请)?(?:于|在|处理|确认|核对|审批|提交|补充|安排)|(?:还|另外|同时|但)(?:需要|要|请)|审批|拍板|签字|提交/u;
const casual=/^(?:早上好|下午好|在吗|在么|你好|您好|辛苦了|谢谢|收到|好[的啊]?|哈哈+|了解了?)[呀呢哈啊吗！!？?。. ]*$/u;

export type ReviewTime={now:number;timeZone:string};
function withinWindow(text:string,at:number,clock?:ReviewTime){
 if(!clock)return true;
 const relative=/(\d{1,2})(分钟|小时)内/u.exec(text);
 if(relative)return at+Number(relative[1])*(relative[2]==='小时'?3600000:60000)>=clock.now;
 const due=messageCalendarDate(text,at,clock.timeZone);
 const today=new Intl.DateTimeFormat('sv-SE',{timeZone:clock.timeZone,dateStyle:'short',timeStyle:'short',hourCycle:'h23'}).format(clock.now);
 if(!due||due!==today.slice(0,10))return false;
 const time=calendarStartTime(text);
 return !time||time>=today.slice(-5);
}

export function requestFacts(attention:DailyMessageAttention,clock?:ReviewTime){
 const {kind}=attention;
 const text=attention.text.replace(/\s+/gu,'');
 const receipt=ack.test(text)&&!additionalAction.test(text);
 const approval=decision.test(text)&&!receipt&&!solved.test(text);
 const proposal=kind==='reply'&&isMeetingProposal(text);
 const request=asks.test(text)||approval||proposal||kind==='decision'&&!receipt&&!inform.test(text);
 const passive=receipt||casual.test(text)||(inform.test(text)||solved.test(text))&&!request;
 const relaxed=deescalated.test(text);
 const blocked=!relaxed&&!solved.test(text)&&blocker.test(text)&&
  (request||/故障|卡住|卡在|阻塞|无法继续|没法继续|停服|紧急|急需/u.test(text));
 const hasLimit=near.test(text)||kind==='deadline';
 const timely=!relaxed&&near.test(text)&&!later.test(text)&&withinWindow(text,attention.at,clock);
 return {approval,request,passive,blocked,timely,kind,proposal,hasLimit,relaxed};
}

/** Rank all still-open requests in the conversation before taking a preview. */
export function requestWeight(attention:DailyMessageAttention){
 const f=requestFacts(attention);
 return (f.blocked||f.timely?80:0)+(f.approval?40:0)+(f.kind==='deadline'?28:f.kind==='schedule'?24:f.kind==='decision'?18:0)+
  (f.request?9:0)-(f.passive?48:0);
}

/** Only invite an optional classifier if it could affect the action. */
export function needsClassifier(item:DailyItem,clock?:ReviewTime){
 const attention=item.messageAttention;
 if(!attention||attention.kind==='follow-up')return false;
 const f=requestFacts(attention,clock);
 if(f.passive||f.approval||f.proposal||f.blocked||f.timely||f.hasLimit||f.kind!=='reply')return false;
 return !item.messageSignals?.broadcast||!!item.messageSignals?.reply;
}

// Repeated one-way mentions alone do not establish a working relationship.
export function repeatedCollaboration(context?:CommunicationContext){
 return !!context&&context.outgoing>0&&(context.exchanges>=3||context.inGroup&&context.exchanges>=2);
}
export function reviewPriority(item:DailyItem,context?:CommunicationContext,advice?:ModelAdvice,clock?:ReviewTime):MessageReview{
 const attention=item.messageAttention!,f=requestFacts(attention,clock),h=item.messageSignals;
 const direct=item.replyTarget?.kind==='direct'||isDailyDirectChats(item.source);
 const targeted=direct||!!(h?.addressed||h?.reply);
 const broadcast=!targeted&&!!h?.broadcast;
 const schedule=f.proposal||f.kind==='schedule'||f.kind==='invitation';
 const decisive=f.approval||f.kind==='decision'&&!f.passive;
 const deadline=f.hasLimit&&!f.passive;
 const collaboration=repeatedCollaboration(context);
 const recurring=!!context&&context.meetings>=2;
 const topic=!!context?.sharedTopic;
 const strong=!!(advice?.engine==='kim'&&(advice.todo>=.7||advice.attention>=advice.threshold||advice.importance>=4)||
   advice?.engine==='jev'&&['immediate','action'].includes(advice.choice));
 const soft=!!(advice?.engine==='kim'&&advice.todo<.25&&advice.attention<.3&&advice.importance<3&&
   ['闲聊寒暄','信息分享','无关/其他'].includes(advice.category)||advice?.engine==='jev'&&advice.choice==='information');
 const timePressure=f.blocked||f.timely;
 const hard=targeted&&timePressure&&!f.passive;
 const risk=targeted&&!f.passive&&(decisive||deadline||schedule);
 // Mere activity in the conversation is never proof that the request was answered.
 const waiting=h?.laterOwn&&soft&&!f.request&&!risk&&!timePressure;
 const importantSignal=targeted&&(f.request||decisive||strong||schedule);
 let score=targeted?38:20;
 if(h?.addressed||h?.reply)score+=7;
 if(h?.spoke)score+=3;
 if(decisive||deadline)score+=22;
 else if(f.request||schedule)score+=10;
 if(collaboration)score+=9;
 if(recurring)score+=3;
 if(topic)score+=9;
 if(timePressure)score+=28;
 if(strong)score+=10;
 if(soft&&!risk&&!hard)score-=14;
 if(broadcast&&!timePressure)score-=10;
 if(f.passive&&!risk)score-=32;
 if(waiting)score-=15;
 const modelUrgent=advice?.engine==='kim'?advice.urgency>=4&&advice.todo>=.65:advice?.choice==='immediate';
 const urgent=hard||!!(targeted&&modelUrgent&&f.request&&!f.hasLimit&&score>=65&&!f.passive&&!waiting&&!f.relaxed&&!later.test(attention.text));
 const priority=urgent?'now':broadcast&&!f.timely?'digest':risk||!f.passive&&score>=55?'important':
   f.passive||waiting||soft&&!importantSignal&&!targeted||score<26&&!schedule&&!f.request?'digest':'normal';
 const reason=[broadcast&&!f.timely?'面向全群的通知':f.passive?'以告知或回执为主':f.blocked?'有明确催办或阻塞':f.timely?'有临近时限':waiting?'你在此后有过发言，仍待核实':
   decisive?'有待确认的事项':deadline?'提到了截止时间':schedule?'涉及日程安排':f.request?'对方提出了具体请求':targeted?'对方直接询问你':'群内通知'];
 if(topic)reason.push('与近期会议议题相关');
 if(collaboration)reason.push('有多次直接协作');
 else if(recurring)reason.push('有多次共同日程');
 if(strong&&reason.length<2)reason.push('辅助判断提示有待办');
 return {score:Math.min(100,Math.max(0,score)),priority,reason:reason.join('，'),engine:advice?.engine??'local'};
}

const order={now:3,important:2,normal:1,digest:0};
export function comparePriority(a:DailyItem,b:DailyItem){
 if(!a.messageReview&&!b.messageReview)return 0;
 const rank=(item:DailyItem)=>item.messageReview?order[item.messageReview.priority]:item.urgent?3:item.messageAttention?1:0;
 return rank(b)-rank(a)||(b.messageReview?.score??0)-(a.messageReview?.score??0);
}
