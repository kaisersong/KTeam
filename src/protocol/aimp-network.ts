export type Tier='L1'|'L2'|'L3';
export type AimpAct='chat'|'propose'|'deliver'|'request';
export type Grant={mine:boolean;peer:string;agent:string;address:string;tier:Tier;request?:{
 id:string;tier:'L2'|'L3';reason:string;expires:number;status:'pending'|'accepted'|'declined'|'withdrawn'|'expired'|'lowered'
}};
export type PermissionChange=
 | {action:'request';peer:string;agent:string;tier:'L2'|'L3';reason:string}
 | {action:'lower';peer:string;agent:string;tier:'L1'|'L2'}
 | {action:'accept'|'decline'|'withdraw';id:string};
export type NetworkContact = {handle:string; agents:string[];grants?:Grant[]};
export type NetworkDirectory = {
  contacts:NetworkContact[];
  pending:{handle:string; canConfirm:boolean}[];
};
export type NetworkView = {revision:string; invite?:string} & (
  | {status:'disconnected'}
  | {status:'pending'; code:string; fingerprint:string; expires:number; paused:boolean}
  | {status:'connected'; address:string; handle:string; directory?:NetworkDirectory; autoReply?:string[]; issue?:'offline'|'unauthorized'}
);
export type NetworkAction =
  | {action:'permission';change:PermissionChange}
  | {action:'autoReply';address:string;enabled:boolean}
  | {action:'link'; agent:string}
  | {action:'poll'|'forget'|'invite'}
  | {action:'accept'; invite:string; share:boolean}
  | {action:'confirm'; handle:string; share:boolean};

export type AimpProgress={
  to:string;
  canReply:boolean;
  last?:{id?:string;at:string;status:'waiting'|'delivered'|'held_for_review'|'expired'|'unknown'|'rejected'};
  incoming?:{id:string;at:string;thread?:string;act?:AimpAct;body:string}[];
  limited?:boolean;
};
export type AimpMessageRequest={revision:string;to:string}&(
 | {action:'read'}
 | {action:'send';act?:AimpAct;body:string;thread?:string}
);

export type AimpLetter={
 id:string;
 address:string;
 act?:AimpAct;
 at:string;
 thread?:string;
 body:string;
 autoStatus?:'queued'|'running'|'ready'|'sent'|'blocked'|'failed'|'uncertain';
 status?:NonNullable<AimpProgress['last']>['status'];
};
export type AimpConversationView={revision:string;incoming:AimpLetter[];outgoing:AimpLetter[]};
