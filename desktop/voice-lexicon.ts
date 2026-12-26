import {safeAppWord,safeControlWord,type VoiceVocabulary} from '../src/protocol/voice-vocabulary.js';
import {localGuideTarget,type VoiceSurface} from './voice-controls.js';

// Only a trusted, current foreground observation supplies control names.
// Keep the unredacted tree, IDs, values and even inactive labels out of IPC.
export function voiceHints(apps:readonly string[],surface?:VoiceSurface):VoiceVocabulary|undefined{
 const controls=new Set<string>();
 for(const item of surface?.controls??[]){
  if(surface&&['AXButton','AXRadioButton','AXCheckBox','AXDisclosureTriangle','AXTab'].includes(item.role)&&
     item.actions.length===1&&item.actions[0]==='click'&&localGuideTarget(surface,{id:item.id})&&safeControlWord(item.label))
   controls.add(item.label);
  if(controls.size===16)break;
 }
 const names=apps.filter(safeAppWord).slice(0,20);
 if(names.length||controls.size)return {apps:names,controls:[...controls]};
}
