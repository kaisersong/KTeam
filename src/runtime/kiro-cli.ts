import {KTeamError} from '../errors.js';
import type {NativeOutput} from './local-agents.js';
import {nativeFailure} from './local-process.js';

const sessionPattern=/^[A-Za-z0-9._-]{8,160}$/;
const deniedPermission=/\[denied\] tool permission approval is not supported in non-interactive mode/i;
const loginRequired=/kiro-cli login|authentication required|not logged in|not signed in|unauthenticated|login required|未登录|请.*登录|需要.*登录/i;

export function kiroArgs({sessionId,readonly,probe,model}:{
 sessionId?:string; readonly?:boolean; probe?:boolean; model?:string;
}={}):string[]{
 const restricted=readonly||probe;
 return [
  'chat','--v3','--no-interactive','--output-format','stream-json',
  ...(restricted?[]:['--trust-all-tools']),
  ...(sessionId?['--resume-id',sessionId]:[]),
  ...(model?['--model',model]:[]),
 ];
}

function framesOf(stdout:string){
 const frames:any[]=[];
 for(const line of stdout.split('\n')){
  const trimmed=line.trim();
  if(!trimmed)continue;
  try{frames.push(JSON.parse(trimmed));}catch{/* Native diagnostics are not assistant messages. */}
 }
 return frames;
}

function sessionIdOf(frame:any){
 const value=frame?.data?.sessionId;
 return typeof value==='string'&&value.trim()?value.trim():undefined;
}

function diagnosticsOf(frames:any[],stdout:string,stderr:string){
 const unstructured=stdout.split('\n').filter(line=>{
  const trimmed=line.trim();
  if(!trimmed)return false;
  try{JSON.parse(trimmed);return false;}catch{return true;}
 });
 const errors=frames.filter(frame=>frame?.type==='runError').flatMap(frame=>
  [frame.data?.message,frame.data?.errorType,frame.data?.stage].filter(value=>typeof value==='string'));
 const finished=frames.filter(frame=>frame?.type==='runFinished'&&frame.data?.status!=='success')
  .flatMap(frame=>[frame.data?.status,frame.data?.stopReason,frame.data?.finalText].filter(value=>typeof value==='string'));
 return [stderr,...unstructured,...errors,...finished].join('\n');
}

function throwMappedFailure(code:string){
 if(code==='native_login_required')throw new KTeamError('native_login_required',503);
 if(code==='native_approval_required')throw new KTeamError('native_approval_required',409);
 throw new KTeamError(code,503);
}

export function parseKiroOutput(stdout:string,stderr:string):NativeOutput{
 const frames=framesOf(stdout);
 const diagnostics=diagnosticsOf(frames,stdout,stderr);
 const visible=[diagnostics,stdout].join('\n');
 if(loginRequired.test(diagnostics))throw new KTeamError('native_login_required',503);
 if(deniedPermission.test(visible))throw new KTeamError('native_approval_required',409);

 const errors=frames.filter(frame=>frame?.type==='runError');
 if(errors.length)throwMappedFailure(nativeFailure({stdout:diagnostics,stderr,code:1}));

 const finished=frames.filter(frame=>frame?.type==='runFinished');
 const done=finished[0];
 if(finished.length!==1||!done){
  const failure=nativeFailure({stdout:diagnostics,stderr,code:1});
  if(failure!=='native_execution_failed')throwMappedFailure(failure);
  throw new KTeamError('native_response_invalid',502);
 }
 if(done.data?.status!=='success')
  throwMappedFailure(nativeFailure({stdout:diagnostics,stderr,code:1}));

 const sessionIds=[...new Set(frames.map(sessionIdOf).filter((value):value is string=>!!value))];
 const sessionId=typeof done.data?.sessionId==='string'&&done.data.sessionId.trim()?done.data.sessionId.trim():sessionIds[0];
 if(typeof sessionId!=='string'||!sessionPattern.test(sessionId)||sessionIds.some(value=>value!==sessionId))
  throw new KTeamError('native_session_invalid',502);

 const chunks=frames.flatMap(frame=>{
  const update=frame?.type==='sessionUpdate'?frame.data?.update:undefined;
  return update?.sessionUpdate==='agent_message_chunk'&&update.content?.type==='text'&&typeof update.content.text==='string'
   ?[update.content.text]:[];
 });
 const chunkText=chunks.join('');
 const truncated=done.data?.finalTextTruncated===true;
 const finalText=typeof done.data?.finalText==='string'?done.data.finalText:undefined;
 let text='';
 if(truncated)text=chunkText;
 else if(finalText!==undefined&&(!chunkText||chunkText===finalText||chunkText.trim()===finalText.trim()))text=finalText;
 else text=chunkText||finalText||'';
 if(deniedPermission.test(text))throw new KTeamError('native_approval_required',409);
 if(!text.trim())throw new KTeamError('native_response_invalid',502);

 const toolCalls=frames.flatMap(frame=>{
  const update=frame?.type==='sessionUpdate'?frame.data?.update:undefined;
  return update&&['tool_call','tool_call_update'].includes(update.sessionUpdate)?[update]:[];
 });
 const metadata=frames.find(frame=>frame?.type==='metadata')?.data;
 const usageSource=metadata?.usage??done.data?.usage;
 const tokens=(value:unknown)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?value:0;
 return {
  text:text.trim(),sessionId,toolCalls,
  model:typeof metadata?.model==='string'?metadata.model:undefined,
  usage:{inputTokens:tokens(usageSource?.inputTokens??usageSource?.input_tokens),outputTokens:tokens(usageSource?.outputTokens??usageSource?.output_tokens)},
  usageReported:!!usageSource,
 };
}
