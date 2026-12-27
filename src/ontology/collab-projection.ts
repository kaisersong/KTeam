import {createHash} from 'node:crypto';
import {parseJson} from '../protocol/json.js';
import {fields,record,text} from '../errors.js';
import {digest} from './evidence.js';
import {verifyTransition} from './lifecycle.js';

export type WorkReference = {id:string;roomId:string;version:string};
export type CollaborationFact = WorkReference & {
  owner?:string;status:string;next:string;deadline?:number;
  handoff?:{id:string;revision:number;state:string;deadline:number};
  assignment?:{
    ref:string;revision:number;assignee:string;state:string;eventId:string;
    intent:string;task:string;commitment?:'promised'|'in_progress'|'fulfilled'|'broken'|'renegotiated';
    artifacts:string[];caveats?:string[];deadline?:number;blocked:boolean;
    declaration?:string;disputed?:boolean;
  };
};
export type CollaborationFacts={items:CollaborationFact[];incomplete:boolean};

// AIMP requires a verifiable receipt even when the agreement requires no
// deliverable. Treat a declaration as evidence, not a business artifact.
export const noDeliveryType='application/vnd.kteam.no-delivery+json';
function declarationReason(body:unknown,hash:string,taskRef:string) {
  if (typeof body!=='string' || Buffer.byteLength(body)>4096 || createHash('sha256').update(body).digest('hex')!==hash) return;
  try {
    const declaration=record(parseJson(body,4096));
    fields(declaration,['kind','taskRef','reason']);
    if (declaration.kind!=='kteam.no-delivery@1'||declaration.taskRef!==taskRef) return;
    return text(declaration.reason,'reason',1000).trim();
  } catch { return; }
}

// An assignment is a projection of a current, room-authorized receipt. A deadline,
// a blocked job or a sentence in a chat never creates or breaks a commitment.
export function projectAssignment(task:Record<string,unknown>,declarationBody?:unknown):CollaborationFact['assignment'] {
  if (typeof task.taskRef!=='string' || typeof task.headId!=='string' || typeof task.assignee!=='string'
    || !Number.isSafeInteger(task.revision) || Number(task.revision)<1) return;
  const terms=task.terms as {deadline?:string}|undefined;
  const deadline=Date.parse(terms?.deadline??'');
  const facts={
    ref:digest([task.roomId,task.taskRef]),revision:Number(task.revision),assignee:task.assignee,
    state:String(task.state),eventId:task.headId,deadline:Number.isFinite(deadline)?deadline:undefined,
    blocked:task.state==='blocked', artifacts:[] as string[],
  };
  switch (task.state) {
    case 'proposed': return {...facts,intent:'proposed',task:'todo'};
    case 'committed':
      verifyTransition('Intent','proposed','accepted');
      return {...facts,intent:'accepted',task:'todo',commitment:'promised'};
    case 'working':
      verifyTransition('Intent','accepted','in_progress');
      verifyTransition('Task','todo','doing');
      verifyTransition('Commitment','promised','in_progress');
      return {...facts,intent:'in_progress',task:'doing',commitment:'in_progress'};
    case 'blocked': {
      const previous=task.previousState;
      if (previous!=='committed' && previous!=='working' && previous!=='delivered') return;
      return {...facts,intent:'blocked',task:'blocked',commitment:previous==='committed'?'promised':'in_progress'};
    }
    case 'disputed':
      // The Broker exposes a dispute, not a ruling. Keep it unresolved.
      return {...facts,intent:'blocked',task:'blocked',blocked:true,disputed:true};
    case 'delivered': case 'accepted': case 'settled': {
      if (!Array.isArray(task.artifacts) || !task.artifacts.length || task.artifacts.some(a=>
        typeof a?.ref!=='string' || !a.ref || !a.version || !/^[a-f0-9]{64}$/.test(a.sha256))) return;
      const verified=(task.artifactVerification as {verified?:boolean}|undefined)?.verified===true;
      const declaration=task.artifacts.find(a=>a.media_type===noDeliveryType);
      const noDeliveryReason=declaration && declarationReason(declarationBody,declaration.sha256,task.taskRef);
      if (declaration && (!verified || task.artifacts.length!==1 || !noDeliveryReason)) return;
      const artifacts=declaration?[]:task.artifacts.map(a=>digest([a.ref,a.version,a.sha256]));
      if (!Array.isArray(task.caveats) || task.caveats.some(c=>typeof c!=='string'||!c.trim())) return;
      // Do not transfer private artifact locations or the text of delivery caveats.
      const caveats=task.caveats.map(c=>digest(c));
      verifyTransition('Task','doing','review');
      const evidence={...facts,artifacts,caveats,declaration:declaration?.sha256};
      if (task.state==='delivered') return {...evidence,intent:'in_progress',task:'review',commitment:'in_progress'};
      if (!verified) return;
      verifyTransition('Task','review','done',{artifacts,caveats,noDeliveryReason});
      verifyTransition('Intent','in_progress','completed');
      verifyTransition('Commitment','in_progress','fulfilled');
      return {...evidence,intent:'completed',task:'done',commitment:'fulfilled'};
    }
    case 'expired':
      if (task.via!=='sequencer' && task.via!=='task.amend') return;
      verifyTransition('Intent','accepted','expired',{via:task.via,eventId:facts.eventId});
      return {...facts,intent:'expired',task:'dropped'};
    default: return;
  }
}
