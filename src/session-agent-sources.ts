export const LINGEE_SESSION_AGENT='lingee';
export const WORKBUDDY_SESSION_AGENT='workbuddy';
const workBuddyWaitInstruction='在本条 WorkBuddy 桌面任务中，用内置 Bash 工具的 run_in_background: true 运行 wait-next 和后续的 reply-and-wait。每个连接只保留一个等待。保留工具返回的任务 ID，完成通知缺少 JSON 时，用 TaskOutput 读取该任务的结果。收到 waiting_elsewhere 表示已有等待，结束本次调用。';

/** These sources connect from an existing session with access to the local KTeam CLI. */
export const SESSION_AGENT_SOURCES=[
 {id:LINGEE_SESSION_AGENT,label:'Lingee（灵基）'},
 {id:WORKBUDDY_SESSION_AGENT,label:'WorkBuddy'},
 {id:'doubao-work',label:'豆包工作'},
 {id:'qwen-work',label:'千问办公'},
 {id:'muse',label:'Muse CLI'},
 {id:'other',label:'其他 Agent'},
] as const;

export function isSessionAgentSource(value:unknown){
 return SESSION_AGENT_SOURCES.some(source=>source.id===value);
}

export function sessionAgentLabel(value:string){
 return SESSION_AGENT_SOURCES.find(source=>source.id===value)?.label??value;
}

/** The copied invitation and CLI recovery must select the same host tool. */
export function sessionAgentWaitInstruction(driver: unknown) {
 switch (driver) {
  case WORKBUDDY_SESSION_AGENT: return workBuddyWaitInstruction;
  case 'qwen-work':
   return '在千问办公的原任务用工作区后台 Shell（mcp__workspace__background_bash，action=start）执行 wait-next 和后续的 reply-and-wait。保存 taskId，启动成功后结束当前回合。完成通知中的 Output 是本次等待结果；如输出不全，用同一任务的 action=logs 读取。若该工具在当前环境不可用，使用原任务提供的 Shell 前台等待，按工具的时间单位设置 10 分钟超时。收到 waiting_elsewhere 就保留已有等待。';
  case 'doubao-work':
   return '在豆包工作的原任务中用 Bash（run_in_background: true，timeout: 600000 毫秒）执行 wait-next 和后续的 reply-and-wait。保存 backgroundTaskId，随即调用 TaskOutput(task_id=该 ID, block=true, timeout=600000) 等待输出。若仍在运行，继续等待同一 ID。收到 waiting_elsewhere 时由已有等待继续。';
  default: return '如果后台工具完成能唤醒原会话，用它运行等待命令；否则让当前回合保持等待工具结果。';
 }
}

export function sessionAgentRenewAfter(driver: unknown) {
 if(driver===LINGEE_SESSION_AGENT)return 120;
 // Give the original task time to rearm before the host's 10-minute tool limit.
 return driver==='qwen-work'||driver==='doubao-work'?480:undefined;
}
