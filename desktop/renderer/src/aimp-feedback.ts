import {taskAccess} from '../../../src/protocol/aimp-task-access.js';
import type {AimpConversationView,AimpLetter,NetworkContact} from '../../../src/protocol/aimp-network.js';

export function canAutoReply(contact:NetworkContact,self:string,address:string){
 return taskAccess(contact,self,address).allowed;
}

export const ruleLabels={assistant:'小K',codex:'Codex',xiaok:'xiaok',webhook:'Webhook'};

const autoLabels:Record<NonNullable<AimpLetter['autoStatus']>,string>={
 queued:'排队中',running:'正在处理',ready:'待交付',sent:'已回传',blocked:'已停止',failed:'处理失败',uncertain:'处理或交付结果待核对，请勿重复发送',
};

const failureLabels:Record<NonNullable<AimpLetter['autoFailure']>,string>={
 input_rejected:'输入未通过本机的安全检查',
 request_unknown:'未能确认模型请求的结果',
 reasoning_only:'模型只返回了推理，没有生成答复',
 incomplete:'模型回复不完整',
 empty:'模型返回空答复',
 timeout:'模型处理超时',
};

export function autoReplyRefreshMs(incoming:AimpLetter[],now=Date.now()){
 let recent=false;
 for(const m of incoming){
  if(m.act!=='propose')continue;
  if(m.autoStatus==='queued'||m.autoStatus==='running'||m.autoStatus==='ready')return 3000;
  if(!m.autoStatus&&Math.abs(now-Date.parse(m.at))<60000)recent=true;
 }
 // Recheck a newly received row, without polling unassigned history forever.
 return recent?15000:0;
}

// The host checks Relay receipts. This timer only reads the local projection
// while the visible conversation has work that can still change in place.
export function aimpConversationRefreshMs(view:AimpConversationView,now=Date.now()){
 let delay=autoReplyRefreshMs(view.incoming,now);
 for(const m of view.outgoing){
  const waiting=m.reply?.state==='pending'&&m.reply.deadline>now;
  if(!waiting&&(!m.id||m.id.startsWith('local-')||!(m.status==='waiting'||m.status==='held_for_review'||m.status==='unknown')))continue;
  const interval=Math.abs(now-Date.parse(m.at))<120000?3000:15000;
  delay=delay?Math.min(delay,interval):interval;
 }
 return delay;
}

// Keep only rows still present in the current account. A stale read must not
// undo a confirmed delivery or transfer a receipt to another message.
export function mergeAimpConversation(previous:AimpConversationView|undefined,next:AimpConversationView){
 if(!previous)return next;
 const delivered=new Map(previous.outgoing.filter(m=>m.status==='delivered').map(m=>[m.id,m]));
 const outgoing=next.outgoing.map(m=>{
  const prior=delivered.get(m.id);
  return prior&&prior.address===m.address&&prior.at===m.at?{...m,status:prior.status}:m;
 });
 return {...next,outgoing};
}

export function permissionError(reason:unknown){
 const detail=String(reason);
 if(detail.includes('aimp_busy'))return '另一项操作正在处理，本次权限变更未提交。请稍后刷新再确认。';
 if(detail.includes('aimp_stale'))return '连接状态已变化，本次权限变更未提交。请刷新并核对申请。';
 if(detail.includes('aimp_unauthorized'))return '设备授权已失效，请在 AIMP Network 设置中重新连接。';
 if(detail.includes('aimp_invalid_permission')||detail.includes('invalid_reason'))return '请核对权限申请、等级和用途。';
 if(detail.includes('client_upgrade_required'))return '客户端与本机服务版本不一致，请更新 KTeam 后再确认权限。';
 return '暂时无法确认权限是否已变更。请刷新，核对当前等级和申请状态后再操作。';
}

const labels={waiting:'等待投递',delivered:'已投递',held_for_review:'待审核',expired:'已过期',unknown:'结果未知，请核对后再操作',rejected:'发送被拒绝'};
export function aimpMailLabel(letter:AimpLetter,receivedDelivery:boolean,receipt?:AimpLetter['status']){
 if(!letter.status){
  if(letter.act==='deliver')return letter.taskFailure?'已收到对方的失败通知':'已收到对方交付';
  if(letter.act==='propose'&&letter.autoStatus){
   const target=letter.autoTarget&&letter.autoTarget!=='assistant'?' → '+ruleLabels[letter.autoTarget]:'';
   if(letter.failureNotice){
    const detail=letter.autoFailure&&Object.hasOwn(failureLabels,letter.autoFailure)?failureLabels[letter.autoFailure]:'处理失败';
    const progress={sent:'失败通知已发出',failed:'失败通知发送失败',uncertain:'失败通知发送结果待核对',blocked:'已停止发送失败通知'};
    return '小K'+target+' · '+detail+' · '+progress[letter.failureNotice]+
     (letter.autoTarget==='assistant'&&letter.autoFailure&&letter.autoFailure!=='input_rejected'?'。可在小K设置中切换模型。':'');
   }
   if(letter.autoFailure==='input_rejected'&&letter.autoStatus==='failed')return '小K · '+failureLabels.input_rejected;
   if(letter.autoTarget==='assistant'&&letter.autoStatus==='failed'&&letter.autoFailure&&Object.hasOwn(failureLabels,letter.autoFailure))
    return '小K · 处理失败 · '+failureLabels[letter.autoFailure]+'。可在小K设置中切换模型。';
   return '小K'+target+' · '+autoLabels[letter.autoStatus];
  }
  if(letter.act==='propose'||letter.act==='request')return '外部来信 · 本机未执行';
  return '外部来信';
 }
 const status=letter.status==='delivered'?'delivered':receipt??letter.status;
 if(letter.reply){
  const state=letter.reply.state;
  if(state==='replied'&&letter.reply.failure)
   return (status==='waiting'?'正在核对投递回执':labels[status])+' · 对方处理失败，已收到通知';
  if(state==='replied'&&status==='waiting')return '已回信 · 正在核对投递回执';
  const reply=state==='replied'?'已回信':state==='blocked'?'授权或身份已变化，已停止等待':
   state==='closed'?'已结束等待':Date.now()-Date.parse(letter.at)>=10000?'短等已超时，后台仍在收信':'等待回信';
  return (status==='unknown'?'未确认投递':labels[status])+' · '+reply;
 }
 if(receivedDelivery&&status==='delivered')return '已投递 · 同一会话已收到交付';
 if(receivedDelivery&&status==='waiting')return '同一会话已收到交付';
 return labels[status];
}
