export const LINGEE_SESSION_AGENT='lingee';
export const WORKBUDDY_SESSION_AGENT='workbuddy';
export const workBuddyWaitInstruction='在本条 WorkBuddy 桌面任务中，用内置 Bash 工具的 run_in_background: true 运行 wait-next 和后续的 reply-and-wait。每个连接只保留一个等待。保留工具返回的任务 ID，完成通知缺少 JSON 时，用 TaskOutput 读取该任务的结果。收到 waiting_elsewhere 表示已有等待，结束本次调用。';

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

export function sessionAgentRenewAfter(driver: unknown) {
 if(driver===LINGEE_SESSION_AGENT)return 120;
 // Give the original task time to rearm before the host's 10-minute tool limit.
 return driver==='qwen-work'?480:undefined;
}
