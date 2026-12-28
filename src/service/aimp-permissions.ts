import type {Grant,PermissionChange} from '../protocol/aimp-network.js';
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

export function permissionChange(value:unknown):PermissionChange{
 const args=record(value);
 const {action,peer,agent,tier,id}=args;
 if(action==='request'||action==='lower'){
  fields(args,['action','peer','agent','tier',...(action==='request'?['reason']:[])]);
  if(typeof peer==='string'&&/^[a-z0-9-]{1,63}$/.test(peer)&&typeof agent==='string'&&/^[a-z0-9_-]{1,63}$/.test(agent)){
   if(action==='lower'&&(tier==='L1'||tier==='L2'))return {action,peer,agent,tier};
   if(action==='request'&&(tier==='L2'||tier==='L3'))return {action,peer,agent,tier,reason:text(args.reason,'reason',120)};
  }
 }else if(action==='accept'||action==='decline'||action==='withdraw'){
  fields(args,['action','id']);
  if(typeof id==='string'&&/^[a-f0-9]{32}$/.test(id))return {action,id};
 }
 throw new KTeamError('aimp_invalid_permission');
}
