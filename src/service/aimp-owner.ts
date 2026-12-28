import type {Grant,NetworkContact,OwnerLink,OwnerChange,PairCode} from '../protocol/aimp-network.js';
import {fields,KTeamError,record} from '../errors.js';

const hexId=/^[a-f0-9]{32}$/;
const pairCode=/^[a-f0-9]{12}$/;

export function ownerChange(input:unknown,self:string):OwnerChange{
 const payload=record(input);
 const {action,peer,id,code}=payload;
 if(action==='request'){
  fields(payload,['action','peer']);
  if(typeof peer==='string'&&peer!==self&&/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(peer))return {action,peer};
 }else if(typeof id==='string'&&hexId.test(id)){
  if(action==='accept'){
   fields(payload,['action','id','code']);
   if(typeof code==='string'&&pairCode.test(code))return {action,id,code};
  }else if(action==='withdraw'||action==='decline'||action==='revoke'){
   fields(payload,['action','id']);
   return {action,id};
  }
 }
 throw new KTeamError('aimp_invalid_owner_link');
}

// A pairing secret is only returned to the initiating desktop once. Never
// cache it in directory snapshots, logs, or credentials on disk.
export function pairedCode(data:Record<string,unknown>,peer:string):PairCode{
 const {id,code,expires_at:expires,status}=data;
 if(status!=='pending'||typeof id!=='string'||!hexId.test(id)||typeof code!=='string'||!pairCode.test(code)||
   typeof expires!=='number'||!Number.isSafeInteger(expires)||expires<=Date.now())throw new KTeamError('aimp_invalid_response');
 return {id,peer,code,expires};
}

export function ownerLink(input:unknown,self:string,peer:string):OwnerLink|undefined{
 if(input==null)return;
 const {id,status,requester,expires_at:expires}=record(input);
 if(typeof id!=='string'||!hexId.test(id)||(requester!==self&&requester!==peer))throw new KTeamError('aimp_invalid_owner_link');
 if(status==='active')return {id,status,requester};
 if(status==='pending'&&typeof expires==='number'&&Number.isSafeInteger(expires))return {id,status,requester,expires};
 throw new KTeamError('aimp_invalid_owner_link');
}

// Use only the Relay-authenticated list of devices, never a prefix or
// substring of a handle supplied by incoming mail.
export function ownContact(rows:unknown,handle:string,address:string):NetworkContact|undefined{
 if(!Array.isArray(rows))return;
 const all=new Set<string>();
 for(const row of rows){
  const id=row?.agent_id;
  if(typeof id!=='string'||!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(id)||row.address!==id+'@'+handle+'.aimp.space'||row.tier!=='L3')continue;
  all.add(row.address);
 }
 if(!all.delete(address)||!all.size)return;
 const agents=[...all].sort();
 const grants:Grant[]=[address,...agents].map(a=>({mine:a===address,peer:handle,agent:a.split('@')[0]!,address:a,tier:'L3'}));
 return {handle,own:true,agents,grants};
}
