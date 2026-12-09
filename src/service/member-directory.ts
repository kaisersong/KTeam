import type {TeamStore} from './team-store.js';

interface AgentRecord {
 id?:unknown;
 archivedAt?:unknown;
 provisioning?:unknown;
}

/** A runtime binding can also belong to a temporary project worker. */
export function isDirectoryMember(store:TeamStore,agent:AgentRecord):boolean {
 if(typeof agent.id!=='string'||agent.archivedAt)return false;
 const external=store.state<{linkId:string}>('external-bot:'+agent.id);
 if(external?.linkId){
  const link=store.operation('agent-link:'+external.linkId);
  if(link?.status==='connected'&&link.result?.botId===agent.id)return true;
 }
 if(!store.binding(agent.id))return false;
 if(agent.provisioning){
  return typeof agent.provisioning==='object'&&'roleKey' in agent.provisioning&&agent.provisioning.roleKey==='kteam-member';
 }
 // Earlier KTeam members can predate provisioning tags. Opening their direct chat left a local receipt.
 return !!store.state<{roomId:string}>('direct-room:'+agent.id)?.roomId;
}
