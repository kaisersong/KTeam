import {attachmentMessageView} from '../../../src/protocol/message-attachments';
import type {Message} from './api';
import {showGeneratedFile} from './artifact-viewer';

const controlText:Record<string,string>={
 stop:'已停止这次回复。可以回复「继续」接着做，也可以直接问新问题。',
 stop_requested:'已收到停止请求。仍有执行结果待核对，可以直接问新问题。',
 continue:'还在处理原来的请求，完成后会在这里回复。',
 resumed:'已接着处理原来的请求，完成后会在这里回复。',
 narrowed:'已按你刚说的范围重新开始。',
 scope_change_held:'已停止按原范围派发。请另发一条消息说明接下来要查什么。',
 review:'这项工作需要先核对执行记录。你可以查看工作详情，或直接问新问题。',
 paused:'团队工作已暂停。恢复团队后，可以再发「继续」。',
 superseded:'会话已有更新的任务。请另发一条消息说明要继续哪项工作。',
 finished:'这项工作已经结束。需要补充什么，可以直接告诉我。',
};
export function StagedControlReceipt({status}:{status?:string}){
 const text=status&&controlText[status];
 return text?<div className="staged-work" role="status">{text}</div>:null;
}

export function StagedWork({jobs,message,library,onReply,onSource}:{jobs:any[];message:Message;library:any[];onReply:()=>void;onSource:(messageId:string)=>void}){
 const job=jobs[0];
 if(!job?.stagedDelivery||job.roomId!==message.roomId||job.originId!==message.messageId||message.sender.kind!=='user')return null;
 const active=['routing','running','waiting','queued'].includes(job.state);
 // Recovery keeps the original message and its verified artifact receipts.
 const source=jobs.find(candidate=>candidate.firstFinding?.sourceId===message.messageId);
 const finding=source?.firstFinding;
 let content;
 if(finding?.sourceId===message.messageId&&finding.kind==='attachment_comparison'){
  const items=attachmentMessageView(message)?.attachments;
  if(items?.length===2&&items.every((f,i)=>f.fileId===finding.fileIds?.[i]&&library.some(item=>item.fileId===f.fileId&&item.sha256===f.sha256))){
   content=<span>已核对「{items[0]!.name}」与「{items[1]!.name}」：两个附件的文件内容{finding.sameBytes?'完全相同':'不同'}。</span>;
  }else if(items?.length===2){
   content=<span>阶段结果所依据的附件当前不可核对。</span>;
  }
 }else if(finding?.sourceId===message.messageId&&finding.kind==='public_research'){
  content=<button className="text-button" onClick={()=>onSource(finding.messageId)}>查看首份已交付的查证结果</button>;
 }else if(finding?.sourceId===message.messageId&&finding.kind==='rendered_file'){
  const artifact=source.generatedFiles?.find((item:any)=>item.id===finding.toolCallId&&item.botId===finding.botId);
  if(artifact)content=<button className="text-button" onClick={()=>void showGeneratedFile({roomId:job.roomId,toolCallId:artifact.id})}>查看阶段产物 · {artifact.file.name}</button>;
 }
 const interrupted=job.stagedInterruption==='narrow'?
  '已收到范围更改，原范围停止派发。已开始的工作请在执行记录中核对。':
  job.stagedInterruption==='stop'?'已收到停止请求，执行记录保留已开始的操作。':undefined;
 const status=interrupted??(job.reason==='staged_routing_not_started'?'分派超时，任务未启动。可以点名负责成员继续。':
  job.state==='queued'?'消息已送达，等待分派':job.state==='routing'?'正在分派成员':undefined);
 if(!content&&!status)return null;
 return <div className="staged-work" role="status">{status&&<span>{status}</span>}{content}
  {content&&active&&!interrupted&&<button className="text-button" onClick={onReply}>纠正这项工作</button>}</div>;
}
