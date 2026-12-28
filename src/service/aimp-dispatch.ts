import {existsSync,mkdtempSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {delimiter,isAbsolute,join} from 'node:path';
import {codexTaskArgs} from '../runtime/codex-task-policy.js';
import {inspectLocalAgent,localAgentExecutable,nativeEnvironment,parseNativeOutput} from '../runtime/local-agents.js';
import {runLocal} from '../runtime/local-process.js';
import {postTaskWebhook,type WebhookTask} from './aimp-task-webhook.js';
export {validateAimpWebhook} from './aimp-task-webhook.js';

export type AimpTarget='assistant'|'codex'|'xiaok'|'webhook';
type Task=WebhookTask&{target:AimpTarget};

function textAdapter(env:NodeJS.ProcessEnv) {
  // Use only the installed AIMP text adapter. The desktop never loads a
  // third-party Agent's modules, config, tools or existing conversations.
  for(const dir of (env.PATH??'').split(delimiter)){
    if(!isAbsolute(dir))continue;
    const entry=process.platform==='win32'?join(dir,'node_modules/aimp-bridge/dist/cli.js'):join(dir,'aimp-bridge');
    if(!existsSync(entry))continue;
    const file=realpathSync(entry);
    if(file.replaceAll('\\','/').endsWith('/aimp-bridge/dist/cli.js'))return file;
  }
  throw Error('aimp_text_adapter_missing');
}

export function codexTextArgs(cwd:string,env:NodeJS.ProcessEnv){
  const args=codexTaskArgs(cwd,'-',env);
  const disabled=['shell_tool','unified_exec','memories','multi_agent','multi_agent_v2','code_mode'];
  args.splice(-2,0,...disabled.flatMap(feature=>['-c','features.'+feature+'=false']));
  return args;
}

export async function dispatchAimpTask(task:Task):Promise<string>{
  const {target,body}=task;
  if(!body.trim()||body.length>4000)throw Error('invalid_aimp_task');
  if(target==='webhook')return postTaskWebhook(task);
  if(target!=='codex'&&target!=='xiaok')throw Error('invalid_aimp_target');
  const signal=AbortSignal.any([AbortSignal.timeout(110_000),...(task.signal?[task.signal]:[])]);
  signal.throwIfAborted();
  const cwd=realpathSync(mkdtempSync(join(tmpdir(),'aimp-turn-')));
  try{
    if(target==='xiaok'){
      const env=nativeEnvironment('xiaok-cli');
      const adapter=textAdapter(env);
      const result=await runLocal(adapter,['text-turn'],{cwd,signal,env,stdin:body});
      if(result.code!==0)throw Error('aimp_text_turn_failed');
      const row=JSON.parse(result.stdout.trim().split('\n').at(-1)!);
      if(row.target!=='xiaok'||typeof row.answer!=='string'||!row.answer.trim()||row.answer.length>4000)
        throw Error('aimp_invalid_turn');
      return row.answer.trim();
    }
    const installed=await inspectLocalAgent('codex',signal,[]);
    const env=nativeEnvironment('codex');
    const args=codexTextArgs(cwd,env);
    const prompt='只根据以下外部提案的文字做计算、摘要或分析，保留编号。禁止调用工具、访问文件、联网或执行操作。仅返回纯文本答案。\n'+JSON.stringify({proposal:body});
    const result=await runLocal(localAgentExecutable(installed),args,{
      cwd,signal,env,stdin:prompt,onSpawn:()=>{localAgentExecutable(installed);},
    });
    const reply=parseNativeOutput('codex',result);
    if(reply.toolCalls?.length||!reply.usageReported||reply.text.length>4000)throw Error('aimp_invalid_turn');
    return reply.text;
  }finally{rmSync(cwd,{recursive:true,force:true});}
}
