import {AimpCollaboration} from './aimp-collaboration';
import type {JointEntry} from './joint-composer';
import './composer-tools.css';

export function ComposerTools({assistant,externalDraft,onReference,joint}:{
 assistant:boolean;externalDraft:boolean;onReference:()=>void;joint?:JointEntry;
}){
 return <div className="composer-tools" role="group" aria-label="消息工具">
  {assistant&&<AimpCollaboration joint={externalDraft?undefined:joint}/>}
  {!externalDraft&&<button type="button" className="icon-button composer-tool" aria-label="引用其他会话"
   aria-haspopup="dialog" data-hint="引用其他会话" onClick={onReference}>
   <svg aria-hidden="true" width="13" height="13" viewBox="0 0 16 16" fill="currentColor">
    <path d="M2 3h4.6v4.5c0 2.8-1.4 4.7-4 5.7l-.7-1.6c1.7-.8 2.4-1.8 2.5-3.4H2zM9.4 3H14v4.5c0 2.8-1.4 4.7-4 5.7l-.7-1.6c1.7-.8 2.4-1.8 2.5-3.4H9.4z"/>
   </svg>
  </button>}
 </div>;
}
