import {useEffect,useRef,useState} from 'react';
import type {NetworkView} from '../../../src/protocol/aimp-network';
import {resolveSingle,singleRequest,type LocalTarget} from './aimp-delegate';
import type {useAimpSkill} from './aimp-skill';
import {api} from './api';

type Input={
 room?:string;value:string;skill:ReturnType<typeof useAimpSkill>;network?:NetworkView;local:LocalTarget[];
 enabled:boolean;busy:boolean;notice:(message:string)=>void;refresh:()=>Promise<void>;consumed:()=>void;
};

// The user submits the labelled, single-recipient preview in the normal
// composer. No conversation history or model-generated draft is attached.
export function useDelegation(input:Input){
 const {room,value,skill,enabled,network,busy}=input;
 const request=room&&enabled&&skill?singleRequest(value,skill.words):undefined;
 const route=request&&resolveSingle(request,network,input.local);
 const stamp=route&&JSON.stringify([room,value,skill?.version,route]);
 const [plain,setPlain]=useState<string>();
 const [posting,setPosting]=useState(false);
 const active=useRef(false);
 const current=useRef(stamp);
 current.current=busy||plain===stamp?undefined:stamp;
 const attempt=useRef<{stamp:string;waitId:string}|undefined>(undefined);
 useEffect(()=>{setPlain(undefined);},[room,value,enabled,skill?.version]);
 if(!skill||!route||!stamp||plain===stamp)return;
 const disabled=busy||posting||!!route.blocked;
 async function send(){
  if(!skill||!stamp||!request||!route?.to||disabled||active.current||current.current!==stamp)return;
  active.current=true;setPosting(true);
  try{
   if(!await skill.current().catch(()=>false)||current.current!==stamp){
    input.notice('委托条件已变化，未发送。请重新核对。');
    skill.reload();return;
   }
   // Don't use the cached directory that produced the preview. A returning
   // local session or a new namesake can change the meaning of a short name.
   const [list,fresh]=await Promise.all([api.bots(),api.aimpNetwork()]).catch(()=>[]);
   if(!Array.isArray(list?.bots)||fresh?.status!=='connected'||network?.status!=='connected'||
      fresh.address!==network.address||current.current!==stamp||
      JSON.stringify(resolveSingle(request,fresh,list.bots))!==JSON.stringify(route)){
    input.notice('收件人或权限已变化或无法核对，未发送。请重新核对。');return;
   }
   if(attempt.current?.stamp!==stamp)
    attempt.current={stamp,waitId:'w_'+crypto.randomUUID().replaceAll('-','')};
   const result=await api.aimpMessage({action:'send',act:'propose',revision:route.revision,to:route.to,
    expectedOwnerId:route.owner,body:route.body,waitId:attempt.current.waitId});
   if(result.last?.status==='rejected'){
    input.notice('委托被拒绝，请核对收件人和共享权限。');return;
   }
   if(!result.last||result.last.status==='unknown')input.notice('投递结果暂不确定，请查看消息状态，勿重复发送。');
   input.consumed();
   attempt.current=undefined;
  }catch(error){
   const detail=String(error);
   if(/aimp_(permission_required|contact_changed|stale|disconnected|busy)/.test(detail))
    input.notice('收件人或权限已变化，未发送。请核对后再委托。');
   else if(/aimp_(invalid|assistant_unavailable|unsafe|text)/.test(detail))
    input.notice('当前文字无法安全发送，请检查敏感内容。');
   else{
    // A lost IPC response may follow a successful write. Do not offer a
    // second submission or fall back to a normal assistant turn.
    input.consumed();
    input.notice('暂时无法确认委托状态，请查看会话中的记录，勿重复发送。');
   }
  }finally{
   try{await input.refresh();}finally{active.current=false;setPosting(false);}
  }
 }
 return {disabled,send:()=>void send(),label:route.to?'委托 '+route.to:'请核对收件人',
  preview:<div className="pending-note" role="status">
   <span>{route.blocked??('委托 '+route.to+' · 双向 L3 · 仅发送本次问题')}</span>
   {route.dormant&&<span>本地连接近期未收件，本次通过 AIMP 发送</span>}
   <button type="button" disabled={posting} onClick={()=>setPlain(stamp)}>只问小K</button>
  </div>};
}
