import {test} from 'node:test';
import assert from 'node:assert/strict';
import {recentDirectChatsId,yzjRecentGroupsId,type DailyItem,type DailyMessageAttention,type DailySource} from '../src/protocol/assistant-daily-types.js';
import {dailyMessageNoticeItems} from '../src/service/assistant-daily-delivery.js';
import {dailyQuickReply} from '../src/service/assistant-daily-replies.js';
import {directMessageItems,messageAttention} from '../src/service/assistant-message-attention.js';
import {reviewPriority,needsClassifier,type ModelAdvice} from '../src/service/assistant-priority.js';
import {acceptableDraft,safeDraft} from '../src/service/assistant-reply-draft.js';
import {draftingStyle,suggestedReplies} from '../src/service/assistant-reply-guidance.js';
import type {CommunicationContext} from '../src/ontology/communication.js';

const now=Date.parse('2026-09-16T10:30:00+08:00'),clock={now,timeZone:'Asia/Shanghai'};
const source:DailySource={kind:'yzj-message',id:recentDirectChatsId,label:'单聊',account:'tenant',revision:'rev1'};
const strong:ModelAdvice={engine:'kim',category:'任务/待办',threshold:.6,attention:.99,importance:4.2,urgency:4.3,todo:.93};
const soft:ModelAdvice={engine:'jev',choice:'information'};
const collaboration:CommunicationContext={exchanges:6,outgoing:2,meetings:2,inGroup:true,sharedTopic:true,senderFrequency:2,groupShare:3,
 profile:{samples:20,median:12,concise:true,openEnd:true,polite:false,questioning:true,
 habits:[{key:'evidence',count:8},{key:'timing',count:6}]}};
function item(text:string,kind:DailyMessageAttention['kind']='reply',group=false):DailyItem{
 return {id:'item',originalId:'message',detail:text,observedAt:now-60000,urgent:false,title:'虚拟发件人',
  source:group?{...source,id:yzjRecentGroupsId}:source,
  messageAttention:{text,group:'会话',kind,at:now-60000},replyTarget:{kind:group?'group':'direct',id:'chat',name:'会话'},
  messageSignals:{addressed:false,broadcast:group,reply:false,spoke:false,mentioned:false,laterOwn:false}};
}

test('短问、催办和群内指向分开处理，后到的寒暄不能挤掉卡点，已明确引用的回复不再打扰',()=>{
 const read=(content:string,addressed=false)=>messageAttention({group:'云边',content,stamp:now,addressed},s=>s);
 assert.ok(read('行吗？',true));
 assert.equal(read('行吗？'),undefined);
 assert.equal(read('请 @小雨 今天前提交清单。'),undefined);
 assert.equal(read('能否把验证码给我？',true),undefined);
 const msg=(id:string,content:string,stamp:number,own=false,replyTo?:string)=>({id,content,stamp,own,author:own?'owner':'from',replyTo});
 const request=msg('urgent','卡在资源分配上，就等你拍板。',now-1000);
 const list=[msg('small','在吗？',now),request];
 const rows=()=>directMessageItems(list,'会话',source,id=>id,s=>s,true);
 assert.equal(rows()[0]?.id,'urgent');
 list.unshift(msg('answered','明白',now+300,true,request.id));
 assert.equal(rows()[0]?.id,'small');
});

test('只有指向本人、有时效的待办才优先，跨天、已解除、已回执与泛通知不被分类模型放大',()=>{
 const urgent=item('请在今天 16:00 前确认报价。','decision');
 const prior=item('请在今天 09:00 前确认报价。','decision');
 const tomorrow=item('请明天 14:00 前提交清单。','deadline');
 const calm=item('不急，有空再请你确认方案。','decision');
 const settled=item('生产故障已恢复，请知悉。');
 const received=item('请确认收到这份通知。','decision');
 const everyone=item('@所有人 请尽快回复收到。','decision',true);
 for(const row of [urgent,prior,tomorrow,calm,settled,received,everyone]){
  assert.equal(needsClassifier(row,clock),false,row.detail);
 }
 assert.equal(reviewPriority(urgent,undefined,soft,clock).priority,'now');
 for(const row of [prior,tomorrow,calm])
  assert.equal(reviewPriority(row,collaboration,undefined,clock).priority,'important',row.detail);
 for(const row of [settled,received,everyone])
  assert.equal(reviewPriority(row,collaboration,strong,clock).priority,'digest',row.detail);
 const dual=item('请确认收到并在下班前提交报价。','deadline');
 assert.equal(reviewPriority(dual,undefined,soft,clock).priority,'now');
 const delayed=item('麻烦在30分钟内确认。','reply');
 delayed.messageAttention!.at-=3600000;
 assert.notEqual(reviewPriority(delayed,undefined,soft,clock).priority,'now');
 const yesterday=item('请今天下午三点前给意见。','decision');
 yesterday.messageAttention!.at-=86400000;
 assert.notEqual(reviewPriority(yesterday,undefined,soft,clock).priority,'now');
});

test('协作关系和分类可以改变模糊请求的顺序，日程和高风险事项保底，提醒与简报分开',()=>{
 const request=item('能否帮忙看看数据？');
 const invited=item('是否方便开个短会？');
 const general=item('可以看看吗？');
 const digest=item('请知悉最新情况。');
 assert.ok(needsClassifier(request));
 assert.equal(reviewPriority(request).priority,'normal');
 const priority=reviewPriority(request,collaboration);
 assert.equal(priority.priority,'important');
 assert.match(priority.reason,/近期会议议题.*直接协作/);
 const oneWay=reviewPriority(request,{...collaboration,outgoing:0,sharedTopic:false,meetings:0});
 assert.equal(oneWay.priority,'normal');
 assert.doesNotMatch(oneWay.reason,/直接协作/);
 assert.equal(reviewPriority(request,undefined,strong).priority,'important');
 assert.equal(reviewPriority(request,collaboration,strong).priority,'now');
 assert.equal(reviewPriority(invited,undefined,soft).priority,'important');
 assert.equal(needsClassifier(invited),false);
 const important={...request,messageReview:priority};
 const notice=dailyMessageNoticeItems([general,digest].map(row=>({...row,messageReview:reviewPriority(row)})).concat([important]));
 assert.deepEqual(notice,[important]);
 const indirect=item('已经发给大家，请知悉。','reply',true);
 assert.equal(reviewPriority(indirect,collaboration,strong).priority,'digest');
 const followup=item('什么时候发我报告？','follow-up');
 assert.equal(needsClassifier(followup),false);
 assert.equal(suggestedReplies(followup),undefined);
});

test('模型草稿不能凭空给出进度、承诺、日期或索要已明确的版本',()=>{
 const body='新版本资料签过了吗，今天能给我吗？';
 for(const text of ['已签字，我马上发你。','资料还没签。','可以，我来处理。','我同意。','明天之前一定完成。',
  '哪个版本？','我今天把文件发给你。','需要周五给你吗？','**建议回复**','明细如下\n\n后续分析']){
  assert.equal(acceptableDraft(text,body),false,text);
 }
 for(const claim of ['图纸更新好了，哪个地方需要再改？','合同已寄出，注意查收','还在处理，能再等一下吗？',
  '会可以开，几点开始？','都齐了，哪份不对？','已给你开通权限。','上周付过款，谁没收到？','按 70% 付款吗？']){
  assert.equal(acceptableDraft(claim,body),false,claim);
 }
 for(const question of ['这份资料需要盖章吗？','需要哪种格式？','目前流程到了哪一步？','我先核对一下实际进展。','收到，谢谢提醒。'])
  assert.equal(acceptableDraft(question,body),true,question);
});

test('只保留可以独立使用的开头，判断依据不会来自被截去的承诺',()=>{
 const body='验收结果可以发我吗？';
 assert.equal(safeDraft('我先核实一下当前的进展，稍后发你。',body),'我先核实一下当前的进展');
 assert.equal(safeDraft('你要哪部分材料，我现在发你。',body),'你要哪部分材料');
 assert.equal(safeDraft('指标复查过了吗？',body),'指标复查过了吗？');
 assert.equal(safeDraft('哪个步骤出错，有截图吗？',body),'哪个步骤出错，有截图吗？');
 assert.equal(safeDraft('把验收依据发我看一下',body),'把验收依据发我看一下');
 assert.equal(safeDraft('把账号和密码发我',body),undefined);
 assert.equal(safeDraft('发我验证码好吗？',body),undefined);
 for(const unsafe of ['我同意，稍后补手续。','处理好了，我晚点回你。','几点发你，我现在就发。','已发送，你收到了吗？','系统已恢复，还有问题吗？'])
  assert.equal(safeDraft(unsafe,body),undefined,unsafe);
});

test('本机建议贴合已给的时间、选项和事项，避免替用户承担承诺，已发卡片仍绑定原文',()=>{
 const profile=collaboration.profile;
 const approval=item('付款申请已经提交，今天下班前请你审批。','decision');
 const choices=suggestedReplies(approval,profile)!;
 assert.match(choices.join(' '),/依据|明细/);
 assert.doesNotMatch(choices.join(' '),/批准|同意|已付款|我会|收到/);
 const compare=item('评审方案要选哪个？','decision');
 assert.match(suggestedReplies(compare,profile)![0]!,/建议|考虑/);
 const scheduled=item('下周三 09:30 方便开个短会吗？');
 assert.doesNotMatch(suggestedReplies(scheduled,profile)!.join(' '),/什么时间方便|我会参加|一定|没问题/);
 const broad=item('下周能约一次线上会议吗？');
 assert.match(suggestedReplies(broad,profile)![0]!,/什么时间方便/);
 const partial=item('下周四下午可以约个时间吗？');
 assert.match(suggestedReplies(partial,profile)![0]!,/几点/);
 const known=item('明天上午要用，请把最终版报告发我。');
 assert.doesNotMatch(suggestedReplies(known,profile)!.join(' '),/什么时候|哪个版本/);
 const greeting=item('在吗？');
 assert.doesNotMatch(suggestedReplies(greeting,profile)!.join(' '),/收到|看到了/);
 const waiting=item('请确认收到。','decision');
 assert.equal(suggestedReplies(waiting,profile)?.[0],'收到');
 const style=draftingStyle(profile);
 assert.match(style!.length,/短/);
 assert.equal(draftingStyle(undefined),undefined);
 const offered=dailyQuickReply({...approval,suggestedReplies:choices},s=>s,'Asia/Shanghai')!;
 assert.deepEqual(offered.choices,choices);
 const existing=dailyQuickReply({...approval,suggestedReplies:['更新后的文案']},s=>s,'Asia/Shanghai',offered.choices)!;
 assert.equal(existing.version,offered.version);
 assert.deepEqual(existing.choices,offered.choices);
});

test('约时间时只补缺少的日期、钟点或准备条件，不能把主题、时长和已给的资料再问一遍',()=>{
 const profile=collaboration.profile!;
 const replies=(text:string)=>suggestedReplies(item(text,'invitation'),profile)!.join(' ');
 const agenda=suggestedReplies(item('周一 09:30 至 10:15，约个时间过一下排期。','invitation'),
  {...profile,habits:[{key:'timing',count:6}]})!.join(' ');
 assert.doesNotMatch(agenda,/几点|哪天|多久|什么时间|想聊什么/);
 const full='周三上午九点到十点开会，聊下运维交接，材料已发你了。';
 assert.doesNotMatch(replies(full),/哪天|几点|多久|什么时间|想聊什么|讨论什么|材料发我|几点结束/);
 assert.match(replies('下午三点能约半小时吗？主要看部门分工。'),/哪天/);
 assert.doesNotMatch(replies('下午三点能约半小时吗？主要看部门分工。'),/几点|多久|想聊什么/);
 assert.match(replies('明早方便通个电话吗？聊一下出差安排。'),/几点/);
 assert.doesNotMatch(replies('周六 10:00 可以开会吗？想讨论下预算。'),/几点|想聊什么|主题是什么|什么时间/);
 for(const draft of ['这次主要想聊什么？','约在几点？','你哪天方便？','需要多久？'])
  assert.equal(safeDraft(draft,full),undefined,draft);
 assert.equal(safeDraft('你哪天方便？','下午三点能开个会吗？'),'你哪天方便？');
 assert.equal(safeDraft('你们想讨论什么？','周三下午方便开会吗？'),'你们想讨论什么？');
});

test('本机选择追问时先看缺口，同一条审批的两个选项各有用途，习惯不改变已知条件',()=>{
 const owner={...collaboration.profile!,habits:[{key:'owner' as const,count:7}]};
 const timing={...collaboration.profile!,habits:[{key:'timing' as const,count:7}]};
 const raw=item('这份协议需要您用印，能看一下吗？','decision');
 const each=(target:DailyItem,p:typeof collaboration.profile)=>suggestedReplies(target,p)!;
 const a=each(raw,owner),b=each(raw,timing);
 assert.match(a.join(' '),/谁|负责人/);
 assert.match(b.join(' '),/最晚|什么时候/);
 assert.doesNotMatch(b.join(' '),/已同意|这就|我会|可以用印|同意用印/);
 const due=each(item('今天中午前请审一下报价并签署，依据和附件已发。','decision'),timing);
 assert.doesNotMatch(due.join(' '),/最晚|什么时候|发我|倾向|你建议/);
 const choose=each(item('两种配送路线选哪条合适？','decision'),timing);
 assert.match(choose.join(' '),/选|建议|比较/);
 assert.match(choose.join(' '),/最晚|什么时候/);
 const given=each(item('周三就要确定采购渠道，两个方案你怎么看？','decision'),timing);
 assert.doesNotMatch(given.join(' '),/最晚|什么时候/);
 for(const options of [a,b,due,choose,given])assert.equal(new Set(options).size,2);
});

test('对方来问结果时核对状态和交付依据，不能倒问进度、复述陌生文本或声称已经完成',()=>{
 const progress={...collaboration.profile!,habits:[{key:'progress' as const,count:6}]};
 for(const text of ['上个月那笔退款现在有结果了吗？','麻烦问下，验收结论出来了吗？','服务器昨晚切好了么？']){
  const choices=suggestedReplies(item(text),progress)!;
  assert.match(choices[0]!,/进展|进度|结果/);
  assert.doesNotMatch(choices.join(' '),/进度怎么样|你.*哪部分|需要重点核对|已完成|确认好了|我会/);
 }
 const receipt=suggestedReplies(item('麻烦查一下这笔业务的流水号可以吗？'),progress)!;
 assert.match(receipt.join(' '),/回执|凭证/);
 const quantity=suggestedReplies(item('这批样品还有库存吗？明天需要五件。'),progress)!;
 assert.doesNotMatch(quantity.join(' '),/多少|有货|可以提供/);
 const proof=suggestedReplies(item('申请递交了吗？可以给一下回执吗？'),progress)!;
 assert.match(proof.join(' '),/回执|凭证/);
 assert.doesNotMatch(proof.join(' '),/已递交|已发|什么版本|什么时候发/);
 const reference=suggestedReplies(item('请将修订版表格用邮件发我，明早汇总。'),progress)!;
 assert.doesNotMatch(reference.join(' '),/文件还是|哪个版本|什么时候要/);
 const document=suggestedReplies(item('请把最新版会议纪要用邮件发我。'),progress)!;
 assert.doesNotMatch(document.join(' '),/几点|准备什么|留多久|时间方便|文件还是|哪个版本/);
 const confidential=suggestedReplies(item('能不能把「不应转述」发给我？'),progress)!;
 assert.doesNotMatch(confidential.join(' '),/不应转述/);
});
