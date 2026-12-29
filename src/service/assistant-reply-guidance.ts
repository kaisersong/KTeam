import type {CommunicationProfile,WorkHabit} from '../ontology/relation-types.js';
import type {DailyItem} from '../protocol/assistant-daily-types.js';
import {requestFacts,type ModelAdvice} from './assistant-priority.js';
import {replyFacts} from './assistant-reply-facts.js';
import {accessReplies,simpleReply} from './assistant-reply-intent.js';

const habits:Record<WorkHabit,string>={
 evidence:'核对依据和实际结果',options:'比较方案和建议',timing:'明确交付时间',owner:'明确由谁负责',progress:'跟进卡点和下一步',
};

// These are communication preferences, never new facts about the request.
// Only bounded, host-generated guidance can enter a draft.
export function draftingStyle(profile?:CommunicationProfile){
 if(!profile)return;
 return {
  length:profile.concise?'尽量一句短话':'用一到两句话说清楚',
  tone:profile.polite?'礼貌自然，可用请或麻烦':'直接说重点，省去客套开场',
  ending:profile.openEnd?'短句可省略末尾句号':'按语义自然断句',
  clarify:profile.questioning?'缺关键事实时直接问一个问题':'有明确下一步时直接说下一步',
  habits:profile.habits.map(h=>habits[h.key]),
 };
}

const requestLabel=(text:string)=>text.match(/验收标准|验收范围|交付范围|需求范围|排期|报价|预算|合同|评审材料|评审意见|会议纪要|测试结果|验证结果|发布计划|数据口径|设计稿|报告|汇报材料|方案|文档|指南|手册|清单|数据|进度|计划|材料/u)?.[0];
const deadlineLabel=(text:string)=>{
 const times=text.match(/(?:今天|明天|本周[一二三四五六日]|周[一二三四五六日])?(?:上午|下午|晚上|中午)?(?:\d{1,2}[:：]\d{2}|\d{1,2}点(?:半|\d{1,2}分)?|下班)之?前/gu);
 return times?.length===1?times[0]:undefined;
};

// Intent and facts choose the action, style only controls phrasing. In
// particular, neither a high score nor a frequent counterpart implies consent.
export function suggestedReplies(item:DailyItem,profile?:CommunicationProfile,advice?:ModelAdvice):string[]|undefined{
 const a=item.messageAttention;
 if(!a||a.kind==='follow-up'||item.source.kind!=='yzj-message'||!item.replyTarget||!item.originalId)return;
 const {text,kind}=a,f=requestFacts(a);
 const brief=!!profile?.concise,please=profile?.polite?'麻烦':'',question=!!profile?.questioning;
 const often=(key:WorkHabit)=>profile?.habits.some(h=>h.key===key);
 const topic=requestLabel(text),by=deadlineLabel(text.replace(/\s+/gu,''));
 const {day,time,duration,scheduled,agenda,versioned,supplied,format}=replyFacts(text);
 const dated=day||time||!!by||f.hasLimit||/(?:这|本|下)(?:周|月|星期)|下班|会前|早上|下午|晚上|中午/u.test(text);
 const review=topic?'我先核一下'+topic+'。':'我先核一下具体情况。';
 const proof=/回执|凭证|单号|编号|流水号|签收记录|回单/u.test(text);
 const proofRequest=proof&&/(?:给|发|提供|查|找|要|有没有|有无|有.{1,6}吗)/u.test(text);
 const subject=topic?'这份'+topic:'这件事';
 const end=(s:string)=>profile?.openEnd?s.replace(/[。]$/u,''):s;
 const ask=(noun:string)=>question?'有'+noun+'吗？':please+'把'+noun+'发我看下。';
 const comparison=brief?'你建议选哪个，为什么？':'这几个方案你更建议哪个？主要考虑是什么？';
 const evidence=ask(topic==='数据'?'数据来源和统计口径':'判断依据和验证结果');
 const timing=dated?'有什么前置条件要一起确认？':brief?'最晚要什么时候定？':please+'说下最晚要什么时候定。';
 const next=often('owner')?'现在谁在跟进，卡在哪一步？':'现在卡在哪一步，需要我协调什么？';
 const access=accessReplies(text,brief,please);
 let drafts:string[];
 if(/^(?:在[吗么]|有空吗|忙吗|忙不忙|方便吗|在不在)[呀呢哈啊？?！!。 ]*$/u.test(text.trim())){
  drafts=[brief?'你说，什么事？':'你说，需要我帮忙看什么？','可以先把事情发我看看。'];
 }else if(access){
  drafts=access;
 }else if(f.passive||kind!=='schedule'&&simpleReply(a)){
  drafts=/^(?:谢谢|辛苦)/u.test(text.trim())?['不客气。','应该的。']:['收到。',profile&&!profile.polite?'看到了。':'收到，谢谢。'];
 }else if(kind==='schedule'){
  drafts=/取消/u.test(text)?['收到，后面有新安排再同步下。','原来的议题还需要单独沟通吗？']:
   ['收到，以最新通知为准。',/会议室|地点/u.test(text)?'线上参会方式有变化吗？':'其他安排有变化吗？'];
 }else if(kind==='invitation'||scheduled||/接电话|方便.{0,8}(?:电话|聊|语音|沟通)|有空.{0,5}(?:聊|吗)|几点.{0,8}方便/u.test(text)){
  const when=time?day?'我先核对下这个时间。':'约在哪天？':day?'具体几点开始？':brief?'你什么时间方便？':'你看什么时间方便？';
  const prepare=supplied?'我先看看你发的材料。':/不用准备|无需准备|不需要准备/u.test(text)?'有变动再同步我。':
   agenda?'需要我提前准备什么？':brief?'有需要提前看的吗？':'需要我提前看哪些内容？';
  drafts=[when,!duration&&(often('timing')||day&&time)?'预计要留多久？':prepare];
 }else if(/报错|无法(?:使用|登录|访问|打开|进入)|(?:登录|访问|提交)失败|进不去|打不开|进不了|系统故障/u.test(text)){
  drafts=[supplied?'现在还有哪些人受影响？':'有什么报错信息或截图吗？','具体到哪一步开始出问题的？'];
 }else if(/审批|签字|签署|盖章|用章|用印|签合同|付款|批准|授权|报销|(?:预算|合同).{0,10}(?:同意|审|定|确认)/u.test(text)){
  const basis=/付款|报销|预算/.test(text)?'金额明细和依据':'申请材料和依据';
  const verify=brief?'我先核下流程和风险点。':'我先核对申请内容和相关风险。';
  const clarify=often('owner')?'谁核对过这份申请？':often('timing')&&!dated?'最晚需要什么时候确认？':
   supplied?'哪个环节需要我重点看？':verify;
  drafts=[supplied?verify:ask(basis),clarify];
 }else if(/卡点|报错|异常|故障|无法继续|无法使用|失败|阻塞|卡在|卡住/u.test(text)){
  const technical=/报错|宕机|故障|复现|系统异常|登录失败|无法使用/u.test(text);
  drafts=[technical?'目前影响范围有多大？':next,technical&&!supplied?ask('复现步骤和报错信息'):'有临时解决办法吗？'];
 }else if(proofRequest||/进展|进度|怎么样了|到哪一步|处理完|什么时候.{0,8}(?:完成|好|给|发)|(?:完|好|过|交|发|出|到|办妥)了[吗么没]|(?:完成|结果|出来|办妥)了?[吗么没]|有(?:没有)?.{0,6}(?:结果|反馈|结论)/u.test(text)){
  const progress=often('progress')?'我先核下进度和下一步。':topic&&topic!=='进度'?'我先核下'+topic+'的最新情况。':'我先核下实际进展。';
  const update=often('timing')&&!dated?'最晚什么时候需要结果？':by?'这个时间点需要最终版还是阶段结果？':
   '我先确认下结果和时间。';
  drafts=[proof?'我先核下状态和凭证。':progress,proof&&!dated&&often('timing')?'你最晚什么时候要用？':proof?progress:update];
 }else if(/选哪|哪种|哪[一两]?个更|(?:建议|推荐|偏向|倾向|选|用|先).{0,6}哪(?:家|套|条|种|个)|二选一|(?:选项|方案).{0,12}(?:还是|对比|比较)|还是.{1,20}[?？]/u.test(text)){
  drafts=[comparison,often('evidence')?evidence:often('timing')&&!dated?timing:'主要差别和成本分别是什么？'];
 }else if(/发(?:给我|我|一[份下])|给(?:我|一?份)|提供|共享|导出|分享|同步.{0,8}(?:文档|材料|报告|数据|清单)/u.test(text)){
  const delivery=versioned||/共享|导出|分享/.test(text)?'发文件还是共享链接方便？':topic?'你要'+topic+'的哪个版本？':'具体需要哪部分内容？';
  drafts=[format?review:delivery,dated?format?'有需要特别标出的内容吗？':versioned?review:'先给关键部分可以吗？':'你什么时候要用？'];
 }else if(f.approval||kind==='decision'||kind==='deadline'||/怎么看|建议|意见|可行|合适|评估|优先级/.test(text)){
  const focus=topic?topic+'里具体要我定哪一项？':'需要我定的具体是哪一项？';
  drafts=[often('options')||topic==='方案'?'你的建议是什么，主要依据呢？':often('evidence')?evidence:focus,
   dated?by?by+'最需要先定哪一项？':'还差什么才能按时完成？':often('timing')?timing:next];

 }else if(/怎么(?:操作|用|做|办|设置)|如何(?:使用|处理|操作)|怎么回事|怎么解决/u.test(text)){
  drafts=['你现在到哪一步了？',supplied?'我先看看具体情况。':ask('操作步骤和截图')];
 }else if(/能否|是否|能不能|可不可以|可以吗|方便吗/u.test(text)){
  drafts=[topic?'我先看下'+topic+'的具体要求。':'有什么前提条件？',often('timing')?timing:'如果不行，还有什么替代办法？'];
 }else if(/哪里|在哪|找谁|谁负责|怎么联系/u.test(text)){
  drafts=['你要找的是哪一块的负责人？','有对应的项目名或链接吗？'];
 }else if(advice?.engine==='kim'&&['信息分享','闲聊寒暄'].includes(advice.category)&&advice.todo<.25&&!/[？?吗么呢]/.test(text)){
  drafts=['收到。',review];
 }else if(/还有(?:没有|多少|余)?|还剩|剩余|够不够/u.test(text)&&/名额|席位|库存|额度|余量|容量|余票|空位/u.test(text)){
  drafts=['我先核下剩余数量。',/[一二三四五六七八九十两\d]+(?:份|个|位|件|名|人|张)/u.test(text)?'有其他限制条件吗？':'需要多少？'];
 }else if(/有没有|了吗|了么|是不是|确认下|麻烦看|请看/.test(text)||supplied){
  drafts=[review,topic?'要重点看'+topic+'的哪一部分？':'有需要重点核对的地方吗？'];
 }else{
  drafts=[topic?subject+'具体哪部分要我看？':brief?'具体想确认哪一点？':'你最需要我确认的是哪一点？',
   often('options')&&text.length>15?'你倾向怎么处理？':often('evidence')&&topic?evidence:review];
 }
 return [...new Set(drafts.map(end))];
}
