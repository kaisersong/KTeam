import {confirmedManualWorkStop} from '../../../src/protocol/work-recovery-view';
import {executionFailure} from '../../../src/protocol/execution-failure';
import {explain, type Bot} from './api';
import {recoveredConnectionError} from './connection-state';

export function WorkRecoveryNotice({recovery,job,bots,reconnecting,busy,onContinue}:{recovery:any;job:any;bots:Bot[];reconnecting:boolean;busy:boolean;onContinue:()=>void}) {
 const expired = recovery?.memberApprovalExpired===true && job?.state==='delivered' && job.needsReview;
 const confirmation=expired||recovery?.approvalExpired===true;
 if (!recovery?.jobId || recovery.jobId!==job?.id || (!expired&&!['stopped','unknown','blocked'].includes(job.state)) || confirmedManualWorkStop(job)) return null;
 const name = bots.find(bot=>bot.id===job.activeBotId)?.name.replace(/ · KTeam .+$/,'') ?? '成员';
 const failure=executionFailure(job),code=failure?.code??job.reason;
 const routingTimeout=failure?.phase==='routing'&&['execution_timeout','model_request_timeout'].includes(code);
 const connectionFailure = recoveredConnectionError(code,{ready:true,broker:{available:true},kswarm:{available:true}});
 const interrupted = recovery?.hostInterrupted || job.state==='stopped' || connectionFailure;
 return <section className="work-recovery" aria-label="中断工作恢复" role="status">
  <strong>{expired?'成员审批已超时，工作尚未完成':confirmation?'确认已过期，工作尚未完成':routingTimeout?'成员分派超时，本轮还没有开始执行':interrupted?`${name}的工作中断了`:explain(code)}</strong>
  {confirmation&&<p>原审批已取消。继续后由{name}核对剩余工作，需要权限时会重新申请。</p>}
  <p>{recovery?.hostInterrupted?'应用重启时，这项工作尚未完成。':''}{reconnecting?'连接暂时中断，正在自动重连。':connectionFailure?'连接已恢复，这项工作尚未完成。':''}已有消息{recovery?.hasDraft?'和工作草稿':''}已保留。{recovery?.completedReplies>0?'已完成的答复不会重复生成。':''}</p>
  {job.handoffRecovery==='interrupted'&&<p>交接没有可核对的恢复标记，已标成中断，不会自动重派。</p>}
  {Array.isArray(job.handoffReceipt?.members)&&job.handoffReceipt.members.length>0&&<ul>{job.handoffReceipt.members.map((member:any)=><li key={member.jobId??member.botId}>{bots.find(bot=>bot.id===member.botId)?.name.replace(/ · KTeam .+$/,'')??'成员'} · {member.phase==='delivered'?'已送达':member.phase==='executed'?'已执行':member.phase==='artifact'?'已有产物':'失败'}</li>)}</ul>}
  {recovery?.canContinue&&<><button className="secondary" disabled={busy||reconnecting} onClick={onContinue}>{busy?'正在准备继续…':reconnecting?'等待连接恢复…':routingTimeout?'重新分派':recovery.native?'检查已有结果':'继续这项工作'}</button><small>{routingTimeout?'将按原消息重新选择处理成员，无需重发。':recovery.native?`${name}会检查已有结果，并说明还需要完成什么。`:`${name}会先检查已有结果，接着处理未完成的部分。`}</small></>}
  {recovery?.reason&&<p>{explain(recovery.reason)}</p>}
 </section>;
}
