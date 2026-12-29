import type {Grant,PermissionChange,BilateralRequest,Tier} from '../protocol/aimp-network.js';
import {fields,KTeamError,record,text} from '../errors.js';

export function grants(row:Record<string,unknown>,self:string,peer:string):Grant[]{
 const all:Grant[]=[];
 for(const mine of [true,false]){
  const owner=mine?self:peer,friend=mine?peer:self;
  const items=mine?row.my_exposed_agents:row.peer_exposed_agents;
  for(const item of Array.isArray(items)?items:[]){
   const id=item?.agent_id;
   if(typeof id!=='string'||!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(id)||item.address!==id+'@'+owner+'.aimp.space'||
      (!mine&&item.owner_handle!==peer)||!['L1','L2','L3'].includes(item.tier))continue;
   const grant:Grant={mine,peer,agent:id,address:item.address,tier:item.tier};
   const request=Array.isArray(row.permission_requests)&&row.permission_requests.find(r=>r?.agent_id===id&&r.owner_handle===owner&&r.friend_handle===friend);
   if(request&&typeof request.id==='string'&&/^[a-f0-9]{32}$/.test(request.id)&&['L2','L3'].includes(request.tier)&&
      ['pending','withdrawn','accepted','declined','lowered','expired'].includes(request.status)&&
      typeof request.reason==='string'&&request.reason.length<=120&&Number.isSafeInteger(request.expires_at)){
    grant.request={id:request.id,status:request.status,tier:request.tier,reason:request.reason,expires:request.expires_at};
   }
   all.push(grant);
  }
 }
 return all;
}

const level=(s:unknown):s is Tier=>s==='L1'||s==='L2'||s==='L3';
const validAgent=(s:unknown):s is string=>typeof s==='string'&&/^[a-z0-9][a-z0-9_-]{0,62}$/.test(s);
const validReason=(s:unknown):s is string=>typeof s==='string'&&!!s.trim()&&s.length<=120&&!/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(s);
export function bilateralRequests(row:Record<string,unknown>,self:string,peer:string,access:Grant[]){
 const list:BilateralRequest[]=[];
 if(!Array.isArray(row.bilateral_requests))return list;
 for(const item of row.bilateral_requests){
  if(!item||typeof item!=='object')continue;
  const {id,status,tier,reason,expires_at:expires,requester_handle:requester,recipient_handle:recipient,
   requester_agent:a,recipient_agent:b,outbound_tier:outbound,return_tier:inbound}=item;
  if(!((requester===self&&recipient===peer)||(requester===peer&&recipient===self))||
     !validAgent(a)||!validAgent(b)||!validReason(reason)||!level(outbound)||!level(inbound)||
     typeof id!=='string'||!/^[a-f0-9]{32}$/.test(id)||!Number.isSafeInteger(expires)||
     !['pending','accepted','withdrawn','declined','expired','invalidated'].includes(status)||
     (tier!=='L2'&&tier!=='L3')||list.some(r=>r.id===id))continue;
  const from=a+'@'+requester+'.aimp.space',to=b+'@'+recipient+'.aimp.space';
  const matches=(address:string,t:Tier)=>access.filter(g=>g.address===address&&g.tier===t).length===1;
  if(status==='pending'&&(!matches(from,inbound)||!matches(to,outbound)))throw new KTeamError('aimp_invalid_directory');
  list.push({id,requester,recipient,from,to,tier,reason,expires,outbound,inbound,status});
 }
 return list;
}

export function permissionChange(value:unknown):PermissionChange{
 const args=record(value);
 const {action,peer,agent,tier,id}=args;
 if(action==='request_both'){
  fields(args,['action','peer','agent','return_agent','tier','outbound_tier','return_tier','reason']);
  const {return_agent:back,outbound_tier:out,return_tier:inc,reason}=args;
  if(typeof peer==='string'&&/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(peer)&&validAgent(agent)&&validAgent(back)&&
    (tier==='L2'||tier==='L3')&&level(out)&&level(inc)&&(out<tier||inc<tier)&&validReason(reason))
    return {action,peer,agent,return_agent:back,outbound_tier:out,return_tier:inc,tier,reason:reason.trim()};
 }else if(action==='request'||action==='lower'){
  fields(args,['action','peer','agent','tier',...(action==='request'?['reason']:[])]);
  if(typeof peer==='string'&&/^[a-z0-9-]{1,63}$/.test(peer)&&typeof agent==='string'&&/^[a-z0-9_-]{1,63}$/.test(agent)){
   if(action==='lower'&&(tier==='L1'||tier==='L2'))return {action,peer,agent,tier};
   if(action==='request'&&(tier==='L2'||tier==='L3'))return {action,peer,agent,tier,reason:text(args.reason,'reason',120)};
  }
 }else if(action==='accept'||action==='decline'||action==='withdraw'||action==='accept_both'||action==='decline_both'||action==='withdraw_both'){
  fields(args,['action','id']);
  if(typeof id==='string'&&/^[a-f0-9]{32}$/.test(id))return {action,id};
 }
 throw new KTeamError('aimp_invalid_permission');
}
