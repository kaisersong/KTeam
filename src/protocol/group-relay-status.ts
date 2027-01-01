type Post={roomId?:string;messageId:string;sourceRef?:{kind?:string;relayId?:string};sender:{kind:string;logicalAgentId?:string}};
type Job={id:string;roomId:string;originId:string;trigger?:string;state:string;reason?:string;activeBotId?:string;
 results?:{botId:string;messageId:string;taskRef?:string}[]};
type Status={text:string;replyId?:string;memberId?:string;canQuote?:boolean};

/** Keep a member submission next to its own receipt, even with unrelated replies in between. */
export function groupRelayStatus(post:Post,jobs:Job[]):Status|undefined{
 const ref=post.sourceRef;
 if(post.sender.kind!=='agent'||!post.roomId||ref?.kind!=='assistant_relay'||!ref.relayId)return;
 const job=jobs.find(row=>row.trigger==='assistant-relay'&&row.roomId===post.roomId&&
  row.originId===post.messageId&&row.id==='job-'+ref.relayId);
 if(!job)return;
 if(job.state==='delivered'){
  const receipt=job.results?.[0];
  if(receipt?.taskRef&&receipt.messageId&&receipt.botId!==post.sender.logicalAgentId&&receipt.botId===job.activeBotId)
   return {text:'查看回复',replyId:receipt.messageId,memberId:receipt.botId};
 }
 if(job.state==='unknown')return {text:'回复是否送达还需核对，请先查看群消息。'};
 if(job.state==='blocked'){
  switch(job.reason){
   case 'group_review_unavailable':return {text:'没有其他符合条件的成员可以接手。',canQuote:true};
   case 'group_review_incomplete':return {text:'评估缺少结论、依据或下一步。',canQuote:true};
   case 'group_relay_scope_changed':return {text:'消息来源或群内分工已变化，已停止评估。'};
   case 'team_budget_exhausted':return {text:'本次评估达到调用上限，请核对设置中的调用预算。'};
   default:return {text:'成员未能完成回复，请查看工作记录。',canQuote:true};
  }
 }
 if(job.state==='queued')return {text:'等待成员接手'};
 if(job.state==='running')return {text:'正在查看',memberId:job.activeBotId};
 if(job.state==='noop'&&job.reason==='group_review_unchanged')return {text:'相同内容已有评估'};
}
