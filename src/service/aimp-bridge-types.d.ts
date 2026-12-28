// Narrow declarations for the installed Bridge distribution's public JS exports.
declare module 'aimp-bridge' {
 export type Raw=import('../vendor/aimp-attachments/wire.js').WireEnvelope;
 export class BridgeStore{
  constructor(dir:string,options?:{create?:boolean});
  loadInbox():{outer:Raw;envelopeId:string}[];
  loadPins():Record<string,{address:string;publicKeyB64:string;keyFingerprint:string;pinnedAt:string}>;
 }
 export class AimpBridgeClient{
  constructor(store:BridgeStore);
  sendMessage(to:string,body:string,options:{act:'deliver';threadId:string;retryIdentity:{nonce:string;timestamp:string};
   idempotencyKey:string;expiresAt:string;checkEnrollment:()=>boolean;relayUrlOverride:string}):Promise<{id:string;status:string}>;
  processInboundEnvelope(e:Raw,isReplay:boolean,relay:string):Promise<unknown>;
  getPendingMessages(handle?:string,relay?:string):Promise<{messages:{id:string;status:string;envelope:Raw}[]}>;
  ackPendingMessages(ids:string[],relay?:string):Promise<unknown>;
 }
 export function selfIdentity(store:BridgeStore):import('../vendor/aimp-attachments/contract.js').Peer;
}
