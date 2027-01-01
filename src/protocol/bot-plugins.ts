import type {TeamPage} from './team-plugins.js';
import type {OfficialWorkspace} from './official-plugins.js';

/** The desktop shell owns all labels, routing and visual assets. No script or arbitrary URI crosses this boundary. */
export const botHeaderCapability = 'bot_header_v1';
export const botMenuIcons = ['newspaper','orbit','chart','calendar','book','ticket','list','search','folder','boxes','branch','review'] as const;
export type BotMenuIcon = typeof botMenuIcons[number];
export type HostView = 'brief_today' | 'knowledge_nebula';

export interface BotPluginTarget {botId:string;roomId?:string}
export interface BotPluginStamp {instanceId:string;ownerEpoch:number}
export interface MenuPreference {
  key:string;
  title:string;
  icon:BotMenuIcon;
}
export interface BotPluginLayout {
  entries:MenuPreference[];
  pinned:string[];
}
export interface BotPluginDescription {
  id:string;
  name:string;
  version:string;
  menus:MenuPreference[];
  source?:'team';
}
export interface BotPluginsView extends BotPluginStamp {
  ok:true;
  botId:string;
  roomId:string;
  revision:number;
  scope:string;
  catalog:BotPluginDescription[];
  layout:BotPluginLayout;
  /** Supplied only for a mounted header. A settings preview cannot open a surface. */
  references:Record<string,string>;
  menuVersion?:string;
}
export interface BotPluginChange extends BotPluginStamp {
  botId:string;
  roomId:string;
  scope:string;
  expectedRevision:number;
  requestId:string;
  layout:BotPluginLayout;
}
export interface BotPluginPreview {ok:true;previewId:string;layout:BotPluginLayout}
export interface BotPluginApply extends BotPluginChange {previewId:string}
export interface BotPluginOpen extends BotPluginStamp {
  botId:string;
  roomId:string;
  reference:string;
}
export type BotPluginSurface = {
  ok:true;
  botId:string;
  roomId:string;
  revision:number;
  scope:string;
} & ({operation:HostView;workspace?:OfficialWorkspace}|{operation:'team_page';page:TeamPage;handle:string});
export const botMenuLimit=3;
export function visibleBotMenus(layout:BotPluginLayout,capacity:number){
  const seen=new Set<BotMenuIcon>();
  const visible:MenuPreference[]=[];
  for(const key of layout.pinned){
    if(visible.length>=Math.min(botMenuLimit,capacity))break;
    const item=layout.entries.find(entry=>entry.key===key);
    if(!item||seen.has(item.icon))continue;
    seen.add(item.icon);
    visible.push(item);
  }
  return visible;
}
export function botPluginChange(view:BotPluginsView,layout:BotPluginLayout,requestId:string):BotPluginChange{
  const {botId,roomId,scope,revision:expectedRevision,instanceId,ownerEpoch}=view;
  return {botId,roomId,scope,expectedRevision,instanceId,ownerEpoch,requestId,layout};
}
