export type ConversationReadState='loading'|'failed'|'ready';

/** Only a completed read may say a conversation has no messages. */
export function ConversationIntro({kind,state,reason,onRetry}:{kind?:string;state:ConversationReadState;reason?:string;onRetry:()=>void}){
 if(state==='ready'&&kind==='assistant')return null;
 return <div className="conversation-intro">
  {state==='loading'?<p role="status">正在加载消息…</p>
   :state==='failed'?<><p role="alert">消息加载失败{reason?'：'+reason:''}</p><button className="text-button" onClick={onRetry}>重试</button></>
   :<p>{kind==='group'?'发一条消息，说说这个群想推进什么。':'发一条消息，开始和成员交流。'}</p>}
 </div>;
}
