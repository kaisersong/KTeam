// Versioned, signed text delivery. Legacy readers display the fixed message.
// A plain sentence (including identical model output) never signals failure.
export const failureText={
 input_rejected:'任务处理失败。接收端无法按本地安全规则处理这份输入。',
 timeout:'任务处理失败。接收端未在时限内完成本次文本任务。',
 invalid_result:'任务处理失败。接收端未生成可交付的完整结果。',
 unavailable:'任务处理失败。接收端未能完成处理，请核对接收端记录。',
} as const;
export type TaskFailure=keyof typeof failureText;
export function isTaskFailure(value:unknown):value is TaskFailure{
 return typeof value==='string'&&Object.hasOwn(failureText,value);
}
export function failureId(code:TaskFailure,nonce:string){
 if(!isTaskFailure(code)||!(/^[a-f0-9]{32}$/).test(nonce))throw Error('invalid_task_failure');
 return 'evt_f1_'+code+'_'+nonce;
}
export function readFailure(id:string,body:string){
 const code=/^evt_f1_([a-z_]+)_[a-f0-9]{32}$/.exec(id)?.[1];
 return isTaskFailure(code)&&body===failureText[code]?code:undefined;
}
