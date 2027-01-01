import type {BotMenuIcon,BotPluginStamp} from './bot-plugins.js';

export const teamPluginCapability='team_pages_v1';
export type TeamCell=string|number;
export type TeamRow=Record<string,TeamCell>;
export type TeamColumn={id:string;label:string;kind:'text'|'number'|'tag'};
export type TeamInput={id:string;label:string;required?:boolean}&(
 |{kind:'text'|'textarea'|'date'|'number'}
 |{kind:'select';options:string[]}
);
export type TeamAction={id:string;operation:string;effect:'read';inputs:TeamInput[]};
export type TeamSection=
 |{kind:'note';text:string}
 |{kind:'metric';label:string;op:'count'|'sum'|'average'|'max'|'min';field?:string;unit?:string}
 |{kind:'chart';label:string;groupBy:string;field?:string}
 |{kind:'table';label:string;fields:string[];filterBy?:string;sortBy?:string;descending?:boolean}
 |{kind:'checklist';label:string;items:string[]}
 |{kind:'form';label:string;fields:TeamInput[]}
 |{kind:'calculation';label:string;op:'add'|'subtract'|'multiply'|'divide';left:string;right:string;unit?:string};
export interface TeamView {
 id:string;
 title:string;
 read?:string;
 columns?:TeamColumn[];
 rows?:TeamRow[];
 allowImport?:boolean;
 sections:TeamSection[];
}
export interface TeamMenu {
 id:string;slot:'bot.header';title:string;icon:BotMenuIcon;view:string;presentation:'panel'|'dialog';
}
export interface TeamManifest {
 manifestVersion:2;hostApi:1;id:string;name:string;version:string;description?:string;
 provider:{kind:'local'}|{kind:'mcp';contract:string};
 actions?:TeamAction[];
 contributes:{menus:TeamMenu[];views:TeamView[]};
}

/** The host sends just the page for the activated menu. The catalog contains no rows or parameter values. */
export interface TeamPage {
 id:string;name:string;version:string;key:string;presentation:TeamMenu['presentation'];view:TeamView;
 query?:{contract:string;action:TeamAction};
}
export interface TeamPackage {
 id:string;name:string;version:string;description?:string;digest:string;
 menus:{title:string;icon:BotMenuIcon;presentation:TeamMenu['presentation'];page:string}[];
 contract?:string;reads:{operation:string;inputs:string[]}[];imports:boolean;
}
export interface TeamInstalled extends TeamPackage {enabled:boolean;previousVersion?:string}
export interface TeamRegistry extends BotPluginStamp {ok:true;revision:number;plugins:TeamInstalled[]}
export type TeamChange='install'|'enable'|'disable'|'rollback'|'remove';
export type TeamPlanInput={action:'install';manifest:unknown}|{action:Exclude<TeamChange,'install'>;id:string;expectedRevision:number};
export type TeamInstallSource={action:'install';source:string}|Exclude<TeamPlanInput,{action:'install'}>;
export interface TeamProposal extends BotPluginStamp {
 expectedRevision:number;previewId:string;action:TeamChange;id:string;digest:string;
}
export interface TeamReview {
 ok:true;valid:true;proposal:TeamProposal;candidate:TeamPackage;current?:TeamInstalled;
 retired:string[];
}
export type TeamPreview=TeamReview|{ok:true;valid:false;issues:{path:string;reason:string}[]};
export interface TeamPageTarget {handle:string;botId:string;roomId:string;scope:string;revision:number;key:string}
export interface TeamSource {id:string;label:string;origin:string}
export interface TeamSources {ok:true;sources:TeamSource[];revision:string;requestId:string}
export interface TeamQuery {target:TeamPageTarget;sourceId:string;expectedRevision:string;values:TeamRow;requestId:string}
export interface TeamResult {ok:true;rows:TeamRow[]}
