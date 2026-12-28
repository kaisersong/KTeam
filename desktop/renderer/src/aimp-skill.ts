import {useEffect,useState} from 'react';
import {api} from './api';
import {vocabulary} from './aimp-prompt';

type Skill={name:string;enabled:boolean;version?:string;versionChanged?:boolean;sourceError?:string;aimpPrompts?:unknown};

// Resolve the same scoped, versioned Skill that the slash menu uses.
// Only the room and Bot IDs cross IPC. Draft text stays in the composer.
async function activeSkill(roomId:string,botId:string){
 const view=await api.botCapabilities({roomId,botId});
 if(!view.supported||view.roomId!==roomId||!Array.isArray(view.skills))return;
 const skill:Skill|undefined=view.skills.find((s:Skill)=>s.name==='aimp');
 if(!skill?.enabled||skill.sourceError||skill.versionChanged||!skill.version)return;
 const words=vocabulary(skill.aimpPrompts);
 if(words)return {roomId,botId,words,version:skill.version};
}

export function useAimpSkill(room?:string,bot?:string){
 const [attempt,reload]=useState(0);
 const [skill,select]=useState<Awaited<ReturnType<typeof activeSkill>>>();
 useEffect(()=>{
  let live=true;
  select(undefined);
  if(room&&bot)void activeSkill(room,bot).then(data=>{if(live)select(data);},()=>{});
  return ()=>{live=false;};
 },[room,bot,attempt]);
 if(!skill||skill.roomId!==room||skill.botId!==bot)return;
 return {words:skill.words,version:skill.version,
  reload:()=>reload(n=>n+1),
  current:()=>activeSkill(skill.roomId,skill.botId).then(next=>next?.version===skill.version,()=>false)};
}
