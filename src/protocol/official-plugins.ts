import type {BotMenuIcon,BotPluginStamp} from './bot-plugins.js';
import type {TeamChange} from './team-plugins.js';

export const officialPluginCapability='official_catalog_v1';
export const officialIds=['kteam.brief','kteam.nebula','delivery.changes'] as const;
export type OfficialId=typeof officialIds[number];
export type AgendaBlock=
 |{kind:'urgent'|'next';title:string;limit:number;order:'source'|'deadline'}
 |{kind:'history';title:string;slots:('morning'|'midday'|'evening')[]}
 |{kind:'team';title:string}
 |{kind:'settings'|'watches'};
export type AgendaWorkspace={
 kind:'agenda';
 tabs:{title:string;blocks:AgendaBlock[]}[];
 filters:{title:string;match:'all'|'message'|'calendar'|'mail'|'news'|'document'}[];
 fields:('source'|'deadline'|'reason'|'detail')[];
 empty:string;
};
export type GraphScene={title:string}&(
 |{mode:'people';filter:'all'|'exchange'|'calendar'}
 |{mode:'topics';kinds:('topic'|'message'|'meeting'|'document'|'tag')[]}
);
export type GraphWorkspace={kind:'graph';scenes:GraphScene[];actions:('sources'|'snapshot')[];empty:string};
export type OfficialWorkspace=AgendaWorkspace|GraphWorkspace;

export type OfficialRelease={id:OfficialId;version:string;api:number;summary:string;changes:string;sha256:string;bytes:number};
export interface OfficialPlugin {
 id:OfficialId;name:string;icon:BotMenuIcon;summary:string;
 release?:OfficialRelease;
 installed?:{version:string;source:'bundled'|'verified'|'local';enabled:boolean;previousVersion?:string};
}
export interface OfficialRegistry extends BotPluginStamp {
 ok:true;revision:number;catalogRevision:number;plugins:OfficialPlugin[];
}
export interface OfficialRequest {
 id:OfficialId;action:TeamChange;expectedRevision:number;catalogRevision:number;
}

export function comparePluginVersions(left:string,right:string){
 const a=left.split('.').map(Number),b=right.split('.').map(Number);
 for(let i=0;i<3;i++)if(a[i]!==b[i])return a[i]!-b[i]!;
 return 0;
}
