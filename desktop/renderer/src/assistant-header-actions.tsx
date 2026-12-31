import {Newspaper,Orbit} from 'lucide-react';

const actions=[
 {panel:'assistant-today',label:'简报',Icon:Newspaper},
 {panel:'ontology-orbit',label:'本体星云',Icon:Orbit},
] as const;

export function AssistantHeaderActions({open}:{open:(panel:typeof actions[number]['panel'])=>void}){
 return <>{actions.map(({panel,label,Icon})=>
  <button key={panel} type="button" className="icon-button" title={label} aria-label={label}
   aria-haspopup="dialog" onClick={()=>open(panel)}>
   <Icon size={18} aria-hidden="true"/>
  </button>
 )}</>;
}
