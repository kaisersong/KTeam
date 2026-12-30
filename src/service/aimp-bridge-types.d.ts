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
 type Peer=import('../vendor/aimp-attachments/contract.js').Peer;
 export type FileCard=import('../vendor/aimp-attachments/contract.js').Signed<{
  type:'aimp-file-card/1';sender:Peer;receiver:Peer;expires:number;cert:string;port:number;
  policy:'private-only'|'lan-only'|'auto'|'cloud-only'|'disabled';lan:string[];tailscale:string[];
 }>;
 type FileContext={store:BridgeStore;dir:string;policy:'private-only'};
 export function createFileCard(store:BridgeStore,sender:Peer,cert:string,port:number,policy:'private-only'):Promise<FileCard>;
 export function serveFiles(context:FileContext,card:FileCard,key:string,only?:'local'):Promise<import('node:https').Server[]>;
 export function sendFiles(context:FileContext,cards:FileCard[],file:string,dryRun:boolean,
  ticket:{sha256:string;claim:(ids:string[])=>Promise<void>}):Promise<{
   results:{id:string;to:string;sha256:string;bytes:number;route?:string;status:string}[];
  }>;
 export function selfIdentity(store:BridgeStore):import('../vendor/aimp-attachments/contract.js').Peer;
}
