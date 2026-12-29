import type {EnterpriseCliProvider} from '../protocol/enterprise-cli.js';
import type {Signal} from './types.js';

export const sourceNames={yzj:'云之家',feishu:'飞书',dingtalk:'钉钉',wecom:'企业微信'} as const;
export type PullSource='yzj'|EnterpriseCliProvider;
export type FeedType=PullSource|'mcp';
export type Relation=Signal['relation'];
export type RelationKind='message'|'meeting'|'document';
export type Interaction='reply_in'|'reply_out'|'mention_in'|'mention_out'|'calendar';
export type Network={
  owner:string;
  names:string[];
  ties:[person:number,source:number,interaction:Interaction][];
};
export type SyncIssue='account'|'unavailable'|'partial'|'paused'|'gap';
export type WorkHabit='evidence'|'options'|'timing'|'owner'|'progress';
export type CommunicationProfile={
 samples:number;median:number;concise:boolean;polite:boolean;questioning:boolean;openEnd:boolean;
 habits:{key:WorkHabit;count:number}[];
};
export type FeedStatus={
  communication?:CommunicationProfile;
  id:string;provider:FeedType;label:string;enabled:boolean;revision:number;
  from:number;through:number;last:number;next:number;running:boolean;issue?:SyncIssue;
  groups:number;blocked:number;messages:number;meetings:number;documents:number;
};
export type RelationQuery={
  operation?:'read'|'status'|'enable'|'pause'|'refresh'|'revoke';
  provider?:PullSource;id?:string;revision?:number;since?:string;page?:number;
};
// The only identifiers the view receives are display references, never a vendor locator.
export type RelationSnapshot={
  topics:string[];
  groupNames?:string[];
  network?:Network;
  sources:[ref:string,occurredAt:number,source:string,group?:number][];
  links:[topic:number,source:number,relation:Relation][];
};
export type RelationResponse={
  feeds:FeedStatus[];version:string;page?:number;more?:boolean;graph?:RelationSnapshot;
};
