import {fields,KTeamError,record,text} from '../errors.js';
import {assertCodexBinding} from './codex-write-grants.js';
import {codexModelOptions,validModelName} from './local-discovery.js';
import type {TeamStore} from './team-store.js';

interface Settings {revision:number;model:string|null;effort:string|null}
const key=(botId:string)=>'codex-model-settings:'+botId;

export function codexModelSettings(store:TeamStore,botId:string):Settings{
 return store.state<Settings>(key(botId))??{revision:0,model:null,effort:null};
}

export async function codexModelView(store:TeamStore,botId:string){
 assertCodexBinding(store,botId);
 const options=await codexModelOptions();
 const bindingRevision=assertCodexBinding(store,botId).revision;
 return {ok:true,bindingRevision,settings:codexModelSettings(store,botId),...options};
}
export type CodexModelView=Awaited<ReturnType<typeof codexModelView>>;

export async function saveCodexModelSettings(store:TeamStore,value:unknown){
 const input=record(value);
 fields(input,['botId','model','effort','expectedRevision','bindingRevision']);
 const botId=text(input.botId,'bot_id'),{model,effort}=input;
 if(model!==null&&!validModelName(model))throw new KTeamError('codex_model_invalid');
 assertCodexBinding(store,botId);
 const options=await codexModelOptions();
 const bindingRevision=assertCodexBinding(store,botId).revision;
 const prior=codexModelSettings(store,botId);
 if(input.bindingRevision!==bindingRevision||input.expectedRevision!==prior.revision)throw new KTeamError('codex_model_changed',409);
 const levels=options.models.find(item=>item.id===(model??options.defaults.model))?.efforts??options.efforts;
 if(effort!==null&&(typeof effort!=='string'||!levels.includes(effort)))throw new KTeamError('codex_effort_invalid');
 const settings={revision:prior.revision+1,model,effort};
 store.setState(key(botId),settings);
 return {ok:true,bindingRevision,settings,...options};
}
