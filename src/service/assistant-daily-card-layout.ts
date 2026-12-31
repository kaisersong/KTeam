import {compileRenderUiToA2ui} from '../../runtime-core/src/a2ui/compiler.js';
import {validateA2uiMessages} from '../../runtime-core/src/a2ui/decoder.js';
import type {RenderUISection} from '../../runtime-core/src/a2ui/protocol.js';

export function compileDailyCardSurface(id:string,title:string,sections:RenderUISection[]){
 const card=compileRenderUiToA2ui({title,sections},{taskId:id,toolUseId:'proactive-brief'});
 if(!validateA2uiMessages(card.messages).ok)throw new Error('Invalid assistant card surface');
 return {artifactId:card.surfaceId,content:JSON.stringify(card.messages)};
}
