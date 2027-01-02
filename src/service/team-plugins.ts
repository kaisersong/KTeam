import {randomUUID} from 'node:crypto';
import {fields,KTeamError,record,text} from '../errors.js';
import {officialPlugins} from '../plugins/official/catalog.js';
import {describeTeamPlugin,digest,parseTeamPlugin,teamPage} from '../plugins/team/manifest.js';
import {TeamWasmRunner} from '../plugins/team/wasm-runner.js';
import type {BotPluginDescription,BotPluginStamp,HostView} from '../protocol/bot-plugins.js';
import type {TeamChange,TeamInstalled,TeamManifest,TeamPage,TeamPreview,TeamRegistry,TeamReview} from '../protocol/team-plugins.js';
import type {TeamStore} from './team-store.js';

type Edition={manifest:TeamManifest;digest:string};
type Item={active:Edition;previous?:Edition;enabled:boolean;links:Record<string,string>};
type Route={operation:HostView;digest:string}|{operation:'team_page';digest:string;page:TeamPage};
type Index={revision:number;ids:string[]};
type Catalog={revision:number;items:Map<string,Item>;routes:Map<string,Route>;catalog:BotPluginDescription[]};
type Preview={review:TeamReview;next:Item|null;expires:number;windowId:string};
const stale=():never=>{throw new KTeamError('team_plugin_changed',409);};
const describe=(item:Item):TeamInstalled=>({...describeTeamPlugin(item.active.manifest),enabled:item.enabled,previousVersion:item.previous?.manifest.version});
function newer(next:string,old:string){
 const parts=old.split('.').map(Number);
 for(const [i,part] of next.split('.').map(Number).entries())if(part!==parts[i])return part>parts[i]!;
 return false;
}

// A prior desktop validates every stored V2 page on startup. Give it an inert page
// with the same route; it must never render stale data as a computation result.
type StoredEdition=Edition&{bundle?:Edition};
function storedEdition(edition:Edition):StoredEdition{
 const {manifest:m}=edition;
 if(m.provider.kind!=='wasm')return edition;
 const {id,name,version,contributes:{menus,views}}=m;
 const fallback=parseTeamPlugin({manifestVersion:2,hostApi:1,id,name,version,provider:{kind:'local'},
  contributes:{menus,views:views.map(({id,title})=>({id,title,sections:[
   {kind:'note',text:'这个插件需要本机计算功能。请更新 KTeam 后再打开。'},
  ]}))}});
 if(!fallback.ok)throw new KTeamError('team_plugin_corrupt',409);
 return {manifest:fallback.manifest,digest:digest(fallback.manifest),bundle:edition};
}

function checked(stored:StoredEdition){
 const edition=stored.bundle??stored;
 const parsed=parseTeamPlugin(edition.manifest);
 if(!parsed.ok||edition.digest!==digest(parsed.manifest))throw new KTeamError('team_plugin_corrupt',409);
 if(stored.bundle&&(parsed.manifest.provider.kind!=='wasm'||stored.digest!==digest(stored.manifest)||
   stored.digest!==storedEdition(edition).digest))throw new KTeamError('team_plugin_corrupt',409);
 return {manifest:parsed.manifest,digest:edition.digest};
}

// A page edit can retain a link. New routes or a different query / input contract require a new user association.
function identities(manifest:TeamManifest){
 return new Map(manifest.contributes.menus.map(menu=>{
  const {query,view}=teamPage(manifest,menu);
  return [menu.id,digest([menu,query,!!view.allowImport,view.allowImport?view.columns:null])];
 }));
}

function nextItem(active:Edition,enabled:boolean,prior?:Item,previous?:Edition):Item{
 const from=prior?.enabled?identities(prior.active.manifest):new Map<string,string>();
 const links=Object.fromEntries([...identities(active.manifest)].map(([key,spec])=>[key,
  enabled&&from.get(key)===spec&&prior?.links[key]?prior.links[key]:randomUUID()]));
 return {active,enabled,links,previous};
}

/** Storage is local to this user and installation. Only the owner host holds package bodies and pending previews. */
export class TeamPlugins{
 readonly wasm=new TeamWasmRunner();
 private readonly key:string;
 private readonly pending=new Map<string,Preview>();
 private cached?:Catalog;
 constructor(private store:TeamStore,private stamp:BotPluginStamp,private now:()=>number,private changed:()=>void){
  this.key='team-pages:v1:'+digest([store.installationId(),'user.local'])+':';
 }
 private index():Index{return this.store.state<Index>(this.key+'index')??{revision:0,ids:[]};}
 catalog():Catalog{
  const {revision,ids}=this.index();
  if(this.cached?.revision===revision)return this.cached;
  const routes=new Map<string,Route>(officialPlugins.routes),catalog=[...officialPlugins.catalog],items=new Map<string,Item>();
  for(const id of ids){
   const stored=this.store.state<Item>(this.key+id);
   if(!stored||stored.active.manifest.id!==id)throw new KTeamError('team_plugin_corrupt',409);
   const item={...stored,active:checked(stored.active)};
   items.set(id,item);
   if(item.enabled!==true)continue;
   const manifest=item.active.manifest;
   const menus=manifest.contributes.menus.map(menu=>{
    const page=teamPage(manifest,menu);
    const link=item.links[menu.id];
    if(!link||routes.has(page.key))throw new KTeamError('team_plugin_corrupt',409);
    routes.set(page.key,{operation:'team_page',digest:link,page});
    return {key:page.key,title:menu.title,icon:menu.icon};
   });
   catalog.push({id,name:manifest.name,version:manifest.version,menus,source:'team'});
  }
  return this.cached={revision,items,routes,catalog};
 }
 private input(value:unknown,keys:string[]){
  const input=record(value);
  fields(input,['instanceId','ownerEpoch','windowId',...keys]);
  if(input.instanceId!==this.stamp.instanceId||input.ownerEpoch!==this.stamp.ownerEpoch)stale();
  const windowId=text(input.windowId,'window_id',64);
  return {input,windowId};
 }
 private view():TeamRegistry{
  const {items,revision}=this.catalog();
  return {ok:true,...this.stamp,revision,plugins:[...items.values()].map(describe)};
 }
 list(value:unknown){this.input(value,[]);return this.view();}

 async plan(value:unknown,signal?:AbortSignal):Promise<TeamPreview>{
  const action=record(value).action as TeamChange;
  const {input,windowId}=this.input(value,action==='install'?['action','manifest']:['action','id','expectedRevision']);
  const {revision,items}=this.catalog();
  let active:Edition,prior:Item|undefined,next:Item|null;
  if(action==='install'){
   const parsed=parseTeamPlugin(input.manifest);
   if(!parsed.ok)return {ok:true,valid:false,issues:parsed.issues};
   const {manifest}=parsed;
   prior=items.get(manifest.id);
   if(!prior&&items.size>=16)throw new KTeamError('team_plugin_limit');
   active={manifest,digest:digest(manifest)};
   if(prior&&prior.active.digest===active.digest)throw new KTeamError('team_plugin_installed',409);
   if(prior&&!newer(manifest.version,prior.active.manifest.version))throw new KTeamError('team_plugin_version',409);
   next=nextItem(active,prior?.enabled??true,prior,prior?.active);
  }else{
   prior=items.get(text(input.id,'plugin_id',76))??stale();
   if(revision!==input.expectedRevision)stale();
   active=prior.active;
   if(action==='remove')next=null;
   else if(action==='rollback'){
    active=checked(prior.previous??stale());
    if(active.manifest.id!==prior.active.manifest.id)stale();
    next=nextItem(active,prior.enabled,prior);
   }else if(action==='enable'||action==='disable'){
    if((action==='enable')===prior.enabled)stale();
    next=nextItem(active,!prior.enabled,prior,prior.previous);
   }else throw new KTeamError('invalid_plugin_action');
  }
  const candidate=describeTeamPlugin(active.manifest);
  if(active.manifest.provider.kind==='wasm'&&['install','rollback','enable'].includes(action)){
   await this.wasm.run(active.manifest.provider,undefined,signal);
   if(this.index().revision!==revision)stale();
  }
  const retired=prior?.enabled?prior.active.manifest.contributes.menus.filter(m=>prior!.links[m.id]!==next?.links[m.id]).map(m=>m.title):[];
  const proposal={...this.stamp,action,id:candidate.id,digest:candidate.digest,previewId:randomUUID(),expectedRevision:revision};
  const review:TeamReview={ok:true,valid:true,proposal,candidate,current:prior&&describe(prior),retired};
  for(const [key,item] of this.pending)if(item.expires<=this.now()||this.pending.size>=12)this.pending.delete(key);
  this.pending.set(proposal.previewId,{review,next,expires:this.now()+5*60_000,windowId});
  return review;
 }
 commit(value:unknown){
  const {input,windowId}=this.input(value,['expectedRevision','action','id','digest','previewId']);
  const previewId=text(input.previewId,'preview_id',64);
  const fingerprint=digest([windowId,input.instanceId,input.ownerEpoch,previewId,input.action,input.id,input.digest,input.expectedRevision]);
  const applied=this.store.transaction(()=>{
   const index=this.index();
   const receipt=this.store.state<{fingerprint:string}>(this.key+'last');
   if(receipt?.fingerprint===fingerprint)return false;
   const plan=this.pending.get(previewId)??stale();
   const {proposal}=plan.review;
   if(plan.windowId!==windowId||plan.expires<=this.now()||input.expectedRevision!==index.revision||
     Object.entries(proposal).some(([k,v])=>v!==input[k]))stale();
   const {id}=proposal;
   const ids=index.ids.filter(key=>key!==id);
   if(plan.next)ids.unshift(id);
   const next=plan.next;
   this.store.setState(this.key+id,next&&{...next,active:storedEdition(next.active),
    previous:next.previous&&storedEdition(next.previous)});
   this.store.setState(this.key+'index',{revision:index.revision+1,ids});
   this.store.setState(this.key+'last',{fingerprint});
   return true;
  });
  if(applied){this.pending.clear();this.cached=undefined;this.changed();}
  return this.view();
 }
}
