import {randomUUID} from 'node:crypto';
import {KTeamError} from '../errors.js';
import {officialPlugins} from '../plugins/official/catalog.js';
import {officialPackages} from '../plugins/official/download.js';
import {OfficialFeed} from '../plugins/official/feed.js';
import {readWorkspace} from '../plugins/official/workspace.js';
import {comparePluginVersions,officialIds,type OfficialId,type OfficialPlugin,type OfficialWorkspace} from '../protocol/official-plugins.js';
import type {TeamChange,TeamInstalled,TeamManifest,TeamPackage} from '../protocol/team-plugins.js';
import type {TeamStore} from './team-store.js';

type NativeEdition={bundled:true}|{signed:string;manifest:unknown};
export type NativeSlot={active?:NativeEdition;previous?:NativeEdition;enabled:boolean;link:string};
export type NativeRecord={slot:NativeSlot;installed?:TeamInstalled;workspace?:OfficialWorkspace};
const invalid=():never=>{throw new KTeamError('invalid_official_plugin',409);};
const changed=():never=>{throw new KTeamError('team_plugin_changed',409);};

export function checkOfficialPage(manifest:TeamManifest){
 const info=officialPackages['delivery.changes'];
 const {menus,views}=manifest.contributes,menu=menus[0];
 if(manifest.id!=='delivery.changes'||manifest.name!==info.name||manifest.provider.kind!=='wasm'||menus.length!==1||
    menu?.id!=='review'||menu.icon!==info.icon||menu.title!==info.name||menu.presentation!=='dialog'||menu.view!=='review'||
    views.length!==1||views[0]?.allowImport||!views[0]?.compute)invalid();
}

/** Native capabilities are fixed in the signed app. Packages can only supply constrained workspaces. */
export class OfficialPlugins{
 private readonly prefix:string;
 constructor(private store:TeamStore,prefix:string,readonly feed:OfficialFeed){
  this.prefix=prefix+'official:';
 }
 private get key(){return this.prefix+'catalog';}
 catalog(){
  const signed=this.store.state<string>(this.key);
  return signed?{...this.feed.read(signed),signed}:{revision:0,plugins:[],signed:undefined};
 }
 async refresh(signal?:AbortSignal){
  const signed=await this.feed.fetch(signal);
  this.store.transaction(()=>{
   const current=this.store.state<string>(this.key);
   this.feed.checkUpdate(current??undefined,signed);
   if(signal?.aborted)changed();
   this.store.setState(this.key,signed);
  });
 }
 cards(installed:Map<string,TeamInstalled>):{plugins:OfficialPlugin[];catalogRevision:number}{
  const catalog=this.catalog();
  const plugins=officialIds.map(id=>{
   const {name,icon,summary}=officialPackages[id],item=installed.get(id);
   const release=catalog.plugins.find(entry=>entry.id===id);
   return {id,name,icon,summary:release?.summary??summary,release,
    installed:item?{version:item.version,source:item.official??'local' as const,enabled:item.enabled,previousVersion:item.previousVersion}:undefined};
  });
  return {plugins,catalogRevision:catalog.revision};
 }
 private edition(id:OfficialId,edition:NativeEdition):{candidate:TeamPackage;workspace?:OfficialWorkspace}{
  const original=officialPlugins.catalog.find(plugin=>plugin.id===id)??invalid();
  const menu=original.menus[0]!;
  const {name,icon,summary}=officialPackages[id];
  const menus:TeamPackage['menus']=[{title:name,page:name,icon,presentation:'dialog'}];
  const base={id,name,menus,reads:[],imports:false};
  if('bundled' in edition){
   if(edition.bundled!==true||Object.keys(edition).length!==1)invalid();
   return {candidate:{...base,official:'bundled',version:original.version,description:summary,
    digest:officialPlugins.routes.get(menu.key)!.digest}};
  }
  const entry=this.feed.verify(edition.signed,id,edition.manifest);
  if(comparePluginVersions(entry.version,original.version)<=0)invalid();
  const workspace=readWorkspace(id,edition.manifest);
  return {workspace,candidate:{...base,official:'verified',version:entry.version,description:entry.summary,digest:entry.sha256}};
 }
 load(id:OfficialId,key:string):NativeRecord{
  const slot=this.store.state<NativeSlot>(this.prefix+id)??{
   active:{bundled:true as const},enabled:true,link:officialPlugins.routes.get(key)!.digest
  };
  if(!slot.active)return {slot};
  const {candidate,workspace}=this.edition(id,slot.active);
  const previousVersion=slot.previous?this.edition(id,slot.previous).candidate.version:undefined;
  if(typeof slot.link!=='string'||!slot.link||typeof slot.enabled!=='boolean')invalid();
  return {slot,workspace,installed:{...candidate,enabled:slot.enabled,previousVersion}};
 }
 plan(id:OfficialId,prior:NativeRecord,action:TeamChange,incoming?:{signed:string;manifest:unknown}){
  const {slot,installed:current}=prior;
  let next:NativeSlot;
  if(action==='install'){
   const edition=incoming??invalid();
   const {candidate}=this.edition(id,edition);
   if(current&&comparePluginVersions(candidate.version,current.version)<=0)throw new KTeamError('team_plugin_version',409);
   next={active:edition,previous:slot.active,enabled:current?.enabled??true,link:current?slot.link:randomUUID()};
  }else{
   if(!current||!slot.active)changed();
   if(action==='remove')next={enabled:false,link:randomUUID()};
   else if(action==='rollback')next={active:slot.previous??changed(),enabled:slot.enabled,link:slot.link};
   else if(action==='enable'||action==='disable'){
    if((action==='enable')===slot.enabled)changed();
    next={...slot,enabled:!slot.enabled,link:randomUUID()};
   }else throw new KTeamError('invalid_plugin_action');
  }
  const {candidate}=this.edition(id,next.active??slot.active??changed());
  const retired=current?.enabled&&next.link!==slot.link?[current.name]:[];
  return {candidate,current,retired,next};
 }
 save(id:string,slot:NativeSlot){this.store.setState(this.prefix+id,slot);}
}
