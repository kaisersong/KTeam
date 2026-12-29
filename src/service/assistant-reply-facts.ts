import {calendarStartTime,invitationTimeRange} from './assistant-calendar-context.js';
import {isMeetingProposal} from './assistant-priority.js';

export const explicitVersion=/最终版|最新版|新版|初稿|终稿|定稿|初版|上次的|最新的|正式版|[vV]\d+/u;
const dayLabel=/(?:今|明|后)[天早晚]|(?:周|星期|礼拜)[一二三四五六日天]|\d{1,2}[日号]|\d{1,2}月\d{1,2}(?!\d)/u;
const hourLabel=/[一二三四五六七八九十两]{1,3}点(?!意见|建议|问题|要求|内容|事项)/u;
const durationLabel=/(?:[一二三四五六七八九十两\d]+个?)?半小时|[一二三四五六七八九十两\d]+(?:个半?小时|小时|分钟|刻钟)/u;
const agendaLabel=/(?:议题|主题|关于|围绕|讨论|沟通|聊|对齐|过一下|对一下|(?:主要|重点|一起|想)看)(?!什么|啥|一?下[吧吗么？?])[\p{L}\d]{2,}|(?:评审|复盘|例|培训|动员|沟通|发布)会/u;
const arrange=/约(?:个?时间|.{0,5}(?:聊|通话|碰面))|通个?电话|碰个头|(?:开个?会|短会|见面).{0,6}(?:可以|方便|[吗么])/u;
const delivery=/邮件|网盘|共享链接|下载链接|发链接|附件|发文件|纸质版|原件|pdf|excel/iu;

// A day, a start time and a duration are independent. In particular a broad
// window such as next week leaves the day open. Never echo arbitrary source text.
export function replyFacts(body:string){
 const text=body.replace(/\s+/gu,'');
 const day=dayLabel.test(text);
 const time=!!calendarStartTime(text)||hourLabel.test(text);
 const duration=durationLabel.test(text)||!!invitationTimeRange(text)||
  /[一二三四五六七八九十两\d]+点半?(?:到|至|[-—~～])[一二三四五六七八九十两\d]+点/u.test(text);
 const scheduled=arrange.test(text)||isMeetingProposal(text);
 const agenda=agendaLabel.test(text);
 const supplied=/见附件|附上|附带|以下是|已(?:经)?(?:发|提供|上传|附)|发你了|在附件|[【[]链接[】\]]/u.test(text);
 const versioned=explicitVersion.test(text)||/修订版|更新版|原版|简版|完整版|第[一二三四五六七八九十\d]+版/u.test(text);
 return {day,time,duration,scheduled,agenda,supplied,versioned,format:delivery.test(text)};
}

// Asking "how much" assumes a change has occurred. Evidence for one
// event (or its opposite) cannot establish another, even in a question.
const changes=[
 /涨幅|涨价|上涨|上调|提价|涨了/u,/增长|增幅|增加/u,
 /降幅|跌幅|降价|下跌|下降|下调|跌了|降了/u,/缩减|减少/u,
 /超支|超预算|超出预算/u,/延期|推迟|延后/u,/逾期|超期/u,
 /缺口/u,/亏损/u,/损失/u,/拖欠/u,/赔偿/u,
].map(event=>({event,amount:new RegExp('(?:'+event.source+')(?:大概|具体|现在|还有|已经|金额|幅度|时间|了|是|有){0,4}(?:多少|多大|多长|多久|几)','u')}));
const uncertain=/没|未|无|不|是否|可能|如果|假如|要是|[?？吗么]/u;
export function assumesUnconfirmedChange(reply:string,source:string){
 const evidence=source.split(/[,，。;；！!]/u);
 return changes.some(({event,amount})=>amount.test(reply)&&
  !evidence.some(clause=>event.test(clause)&&!uncertain.test(clause)));
}

export function repeatsKnownDetail(reply:string,body:string){
 const q=reply.replace(/\s+/gu,'');
 const facts=replyFacts(body);
 if(facts.versioned&&/哪(?:个|一)?版|什么版本|(?:稿|版).{0,5}还是.{0,12}(?:稿|版)|是否(?:需要|要|用).{0,5}(?:版|稿)/u.test(q))return true;
 if(facts.format&&/文件还是|还是(?:发)?链接|什么格式|什么方式发/u.test(q))return true;
 if(!facts.scheduled&&!/开(?:个|次)?会|短会|会议|通话|视频聊/u.test(body))return false;
 return facts.day&&/哪天|几号|周几|星期几/u.test(q)||
  facts.time&&/(?:几点|什么时间|什么时候)(?!结束|散会|截止|完成|提交|交付|到期)/u.test(q)||
  facts.duration&&/多久|多长时间|几分钟|几个小时/u.test(q)||
  facts.agenda&&/(?:聊|讨论|沟通)(?:点|一下)?(?:什么|啥)|(?:议题|主题)(?:是|有)?(?:什么|哪些)/u.test(q);
}
