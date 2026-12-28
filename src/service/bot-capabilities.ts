import {parseConversationReviewCommand,parseSkillCommand,skillCommandNeedsList} from '../protocol/skill-command.js';
import {KTeamError,fields,record,text} from '../errors.js';
import type {Upstreams} from '../adapters/upstream.js';
import type {TeamStore} from './team-store.js';
import {sharedRuntime} from '../runtime/native.js';
import {effectiveWorkspace} from './kteam-space.js';
import {scopedCatalog,skillSnapshot,skillSource,parseSkillPins} from '../runtime/skill-library.js';
import type {SkillScope} from '../runtime/skill-library.js';
import {appPreferences} from './app-preferences.js';
import {profile,parseDisabledSkills} from './bot-profile.js';
import {parseToolScope} from '../runtime/tool-scope.js';
import type {MailCapability,MailCapabilityAccount} from '../protocol/mail-capability.js';

export function effectiveDisabledSkills(global:string[],bot:any):string[]{
 return [...new Set([...global,...(profile(bot).disabledSkills??[])])];
}

export class BotCapabilities {
 constructor(private upstream:Upstreams,private store:TeamStore){}

 async validateCommand(roomId:string,message:string){
  if(parseConversationReviewCommand(message)!==undefined){
   if(this.store.settings(roomId)?.kind!=='direct')throw new KTeamError('routine_review_private_required',403);
   const {members}=await this.upstream.membership(roomId);
   const bots=(members as any[]).filter(member=>member.status==='active'&&member.subject?.kind==='agent');
   if(bots.length!==1||this.store.binding(bots[0].subject.logicalAgentId)?.kind!=='xiaok-hosted')
    throw new KTeamError('routine_bot_unavailable',403);
   return;
  }
  const command=parseSkillCommand(message),listing=skillCommandNeedsList(message);if(!command&&!listing)return;
  const kind=this.store.settings(roomId)?.kind;if(kind!=='assistant'&&kind!=='direct')throw new KTeamError('skill_command_private_only',409);
  if(listing)throw new KTeamError('skill_command_choose',409);
  const members=(await this.upstream.membership(roomId)).members as any[],bots=members.filter(member=>member.status==='active'&&member.subject?.kind==='agent');
  if(bots.length!==1)throw new KTeamError('skill_command_private_only',409);
  const view=await this.view(bots[0].subject.logicalAgentId,roomId),skill=view.skills.find((skill:any)=>skill.name===command!.name);
  if(!view.supported)throw new KTeamError('bot_skills_external',409);
  if(!skill||!skill.enabled||skill.sourceError||skill.versionChanged)throw new KTeamError('skill_command_unavailable',409);
 }
 private async bot(botId:string){
  if(!this.store.binding(botId)&&!this.store.state('external-bot:'+botId))throw new KTeamError('bot_not_managed',403);
  const bot=((await this.upstream.listBots()).agents as any[]).find(bot=>bot.id===botId&&!bot.archivedAt);
  if(!bot)throw new KTeamError('agent_not_found',404);
  return bot;
 }

 async scope(botId:string,roomId?:string){
  const selected=roomId??this.store.state<any>('direct-room:'+botId)?.roomId;if(!selected||!this.store.settings(selected))throw new KTeamError('skill_room_denied',403);const snapshot=await this.upstream.membership(selected),members=snapshot.members as any[];
  if((snapshot.room as any)?.status!=='active'||!members.some(member=>member.status==='active'&&member.subject?.kind==='user'&&member.subject.userId==='user.local')||!members.some(member=>member.status==='active'&&member.subject?.kind==='agent'&&member.subject.logicalAgentId===botId))throw new KTeamError('skill_room_denied',403);
  return {scope:{root:this.store.root,botId,roomId:selected} as SkillScope,room:snapshot.room as any};
 }
 async catalog(botId:string,roomId?:string){const bot=await this.bot(botId),selected=await this.scope(botId,roomId),core=await sharedRuntime(),issues:any[]=[],catalog=scopedCatalog(core,effectiveWorkspace(this.store,botId,selected.scope.roomId,profile(bot).workspace),selected.scope,issue=>issues.push(issue));await catalog.reload();if(catalog.list().length>500)throw new KTeamError('skill_catalog_too_large',409);return {...selected,bot,core,catalog,issues};}
 async mail(botId:string,roomId:string|undefined,accounts:()=>Promise<MailCapabilityAccount[]>):Promise<MailCapability>{
  const before=await this.scope(botId,roomId),bot=await this.bot(botId),binding=this.store.binding(botId);
  if(binding?.kind!=='xiaok-hosted')return {host:'external',member:'unknown',accounts:[]};
  const member=parseToolScope(profile(bot).toolScope).network==='off'?'denied':'allowed';
  if(member==='denied')return {host:'available',member,accounts:[]};
  const listed=await accounts().catch(()=>undefined);
  const [after,current]=await Promise.all([this.scope(botId,before.scope.roomId),this.bot(botId)]);
  if(after.room.revision!==before.room.revision||profile(current).revision!==profile(bot).revision||
   this.store.binding(botId)?.revision!==binding.revision||this.store.state('source-changing:'+botId))
   throw new KTeamError('team_scope_changed',409);
  return {host:listed?'available':'unknown',member,accounts:listed??[]};
 }
 async view(botId:string,roomId?:string,mailAccounts?:()=>Promise<MailCapabilityAccount[]>):Promise<any>{
  const bot=await this.bot(botId),binding=this.store.binding(botId),supported=binding?.kind==='xiaok-hosted';
  const mail=mailAccounts&&supported?await this.mail(botId,roomId,mailAccounts):undefined;
  if(!supported)return {ok:true,supported:false,reason:'外接 Agent 使用自己的技能环境，请在原 Agent 中管理。',profileRevision:profile(bot).revision,skills:[],mail};
  const {scope,room,catalog,issues,bot:catalogBot}=await this.catalog(botId,roomId),pins=parseSkillPins(profile(catalogBot).skillPins).filter(pin=>pin.roomId===scope.roomId),global=new Set(appPreferences(this.store).disabledSkills),local=new Set(profile(catalogBot).disabledSkills??[]),budget={remaining:64*1024*1024};
  return {ok:true,supported:true,mail,roomId:scope.roomId,roomTitle:room.title,roomRevision:room.revision,profileRevision:profile(catalogBot).revision,disabledSkills:[...local],coverage:issues.length?'partial':'ready',unavailable:issues.length,skills:[...catalog.list(),...pins.filter(pin=>!catalog.get(pin.name)).map(pin=>({name:pin.name,description:'固定版本的来源已缺失，恢复来源或取消固定后再执行。',source:'missing'}))].map((skill:any)=>{
   const enabled=!global.has(skill.name)&&!local.has(skill.name);
   let snapshot:ReturnType<typeof skillSnapshot>|undefined,sourceError:string|undefined;
   try{snapshot=skillSnapshot(skill,budget,enabled&&skill.name==='aimp');}
   catch(error){sourceError=error instanceof KTeamError?error.code:'skill_source_unavailable';}
   const version=snapshot?.version,pin=pins.find(pin=>pin.name===skill.name),versionChanged=!!pin&&pin.version!==version;
   return {name:skill.name,description:skill.description,source:skillSource(skill,scope),path:skill.path,version,sourceError,
    pinnedVersion:pin?.version,versionChanged,enabled,globallyDisabled:global.has(skill.name),
    ...(enabled&&!versionChanged&&snapshot?.aimpPrompts?{aimpPrompts:snapshot.aimpPrompts}:{})};
  })};
 }
 async preview(value:unknown){const input=record(value);fields(input,['botId','roomId','name','expectedVersion']);const botId=text(input.botId,'bot_id'),roomId=text(input.roomId,'room_id'),name=text(input.name,'skill_name',256),loaded=await this.catalog(botId,roomId);if(this.store.binding(botId)?.kind!=='xiaok-hosted')throw new KTeamError('bot_skills_external',409);const skill=loaded.catalog.get(name);if(!skill)throw new KTeamError('skill_source_changed',409);const snapshot=skillSnapshot(skill);if(snapshot.version!==input.expectedVersion)throw new KTeamError('skill_source_changed',409);await this.scope(botId,roomId);return {ok:true,name,source:skillSource(skill,loaded.scope),path:skill.path,...snapshot,content:loaded.core.redactSecrets(snapshot.content).text};}
 async pin(value:unknown){
  const input=record(value);fields(input,['botId','roomId','name','expectedRevision','expectedRoomRevision','version','action']);const botId=text(input.botId,'bot_id'),roomId=text(input.roomId,'room_id'),name=text(input.name,'skill_name',256),loaded=await this.catalog(botId,roomId);if(this.store.binding(botId)?.kind!=='xiaok-hosted')throw new KTeamError('bot_skills_external',409);const current=profile(loaded.bot),pins=parseSkillPins(current.skillPins),previous=pins.find(pin=>pin.roomId===roomId&&pin.name===name);if(input.expectedRevision!==current.revision||input.expectedRoomRevision!==loaded.room.revision)throw new KTeamError('bot_profile_changed',409);
  if(input.action==='pin'){const skill=loaded.catalog.get(name);if(!skill||input.version!==skillSnapshot(skill).version)throw new KTeamError('skill_source_changed',409);}else if(input.action!=='unpin'||!previous||input.version!==previous.version)throw new KTeamError('skill_pins_invalid',409);
  const next=pins.filter(pin=>pin!==previous);if(input.action==='pin')next.push({roomId,name,version:String(input.version)});parseSkillPins(next);if((await this.scope(botId,roomId)).room.revision!==loaded.room.revision)throw new KTeamError('skill_room_changed',409);
  const result=await this.upstream.updateBot(botId,{kteamProfile:{...current,skillPins:next,revision:current.revision+1},expectedKteamProfileRevision:current.revision});return {ok:true,botId,profile:profile(result.agent)};
 }

 async save(value:unknown){
  const input=record(value);fields(input,['botId','expectedRevision','disabledSkills']);
  const botId=text(input.botId,'bot_id'),bot=await this.bot(botId);
  if(this.store.binding(botId)?.kind!=='xiaok-hosted')throw new KTeamError('bot_skills_external',409);
  const current=profile(bot),disabledSkills=parseDisabledSkills(input.disabledSkills);parseSkillPins(current.skillPins);
  if(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision!==current.revision)throw new KTeamError('bot_profile_changed',409);
  const result=await this.upstream.updateBot(botId,{kteamProfile:{...current,disabledSkills,revision:current.revision+1},expectedKteamProfileRevision:current.revision});
  return {ok:true,botId,profile:profile(result.agent)};
 }
}
