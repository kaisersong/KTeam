import {Quote} from 'lucide-react';
import {AimpCollaboration} from './aimp-collaboration';
import './composer-tools.css';

export function ComposerTools({assistant,externalDraft,onReference}:{
 assistant:boolean;externalDraft:boolean;onReference:()=>void;
}){
 return <div className="composer-tools" role="group" aria-label="消息工具">
  {assistant&&<AimpCollaboration/>}
  {!externalDraft&&<button type="button" className="icon-button composer-tool" aria-label="引用其他会话"
   aria-haspopup="dialog" data-hint="引用其他会话" onClick={onReference}>
   <Quote size={18} aria-hidden/>
  </button>}
 </div>;
}
