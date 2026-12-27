import {randomUUID} from 'node:crypto';
import {KTeamError,fields,record,text} from '../errors.js';
import type {NetworkDirectory,RuleConfig,RuleView} from '../protocol/aimp-network.js';
import {validateAimpWebhook} from './aimp-task-webhook.js';

// Legacy grants without a rule mean "assistant". A configured rule never
// falls back to the assistant or to another target on failure.
export type AutoGrant={address:string;since:number;id:string;rule?:RuleConfig;ownerId?:string};

function parseRule(input:unknown):RuleConfig{
 const rule=record(input);
 const {target}=rule;
 fields(rule,['target','keyword',...(target==='webhook'?['url','secret']:[])]);
 let keyword:string|undefined;
 if(rule.keyword!==undefined){
  keyword=text(rule.keyword,'keyword',80).trim();
  if(/[\p{Cc}\p{Cf}]/u.test(keyword))throw new KTeamError('aimp_invalid_keyword');
 }
 if(target==='webhook'){
  const url=text(rule.url,'url',2048),secret=text(rule.secret,'secret',256);
  try{validateAimpWebhook(url,secret);}catch{throw new KTeamError('aimp_invalid_webhook');}
  return {target,keyword,url,secret};
 }
 if(target==='assistant'||target==='codex'||target==='xiaok')return {target,keyword};
 throw new KTeamError('aimp_invalid_rule');
}

function authority(friends:NetworkDirectory,own:string,address:string){
 const contact=friends.contacts.find(c=>c.agents.includes(address));
 if(!contact||own===address)return;
 const ownerId=contact.own?'self':contact.ownerLink?.status==='active'?contact.ownerLink.id:undefined;
 const allowed=[true,false].every(mine=>contact.grants?.some(g=>g.mine===mine&&g.peer===contact.handle&&
  g.address===(mine?own:address)&&(g.tier==='L3'||(!ownerId&&g.tier==='L2'))));
 if(allowed)return {ownerId};
}

export function authorized(friends:NetworkDirectory,own:string,grant:AutoGrant){
 const active=authority(friends,own,grant.address);
 return !!active&&(!grant.ownerId||active.ownerId===grant.ownerId);
}

export function matches(grant:AutoGrant,content:string,sentAt:number){
 const keyword=grant.rule?.keyword;
 return sentAt>=grant.since&&(!keyword||content.includes(keyword));
}

export function newGrant(address:string,own:string,friends:NetworkDirectory,config:unknown):AutoGrant{
 const active=authority(friends,own,address);
 if(!active)throw new KTeamError('aimp_permission_required',403);
 const rule=parseRule(config);
 return {address,since:Date.now(),id:randomUUID(),rule,ownerId:active.ownerId};
}

export function ruleViews(grants:AutoGrant[],own:string,friends?:NetworkDirectory):RuleView[]{
 return grants.map(grant=>{
  const {address,rule}=grant;
  const result:RuleView={address,target:rule?.target??'assistant'};
  if(grant.ownerId)result.ownerBound=true;
  if(rule?.keyword)result.keyword=rule.keyword;
  // The URL path may contain a private callback identifier.
  if(rule?.target==='webhook')result.origin=new URL(rule.url).origin;
  if(!friends||!authorized(friends,own,grant))result.blocked=true;
  return result;
 });
}
