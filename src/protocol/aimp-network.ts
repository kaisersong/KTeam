export type NetworkContact = {handle:string; agents:string[]};
export type NetworkDirectory = {
  contacts:NetworkContact[];
  pending:{handle:string; canConfirm:boolean}[];
};
export type NetworkView = {revision:string; invite?:string} & (
  | {status:'disconnected'}
  | {status:'pending'; code:string; fingerprint:string; expires:number; paused:boolean}
  | {status:'connected'; address:string; handle:string; directory?:NetworkDirectory; issue?:'offline'|'unauthorized'}
);
export type NetworkAction =
  | {action:'link'; agent:string}
  | {action:'poll'|'forget'|'invite'}
  | {action:'accept'; invite:string; share:boolean}
  | {action:'confirm'; handle:string; share:boolean};

export type AimpProgress={
  to:string;
  canReply:boolean;
  last?:{id?:string;at:string;status:'waiting'|'delivered'|'held_for_review'|'expired'|'unknown'|'rejected'};
  incoming?:{id:string;at:string;thread?:string;body:string}[];
  limited?:boolean;
};
export type AimpMessageRequest={revision:string;to:string}&(
 | {action:'read'}
 | {action:'send';body:string;thread?:string}
);

export type AimpLetter={
 id:string;
 address:string;
 at:string;
 thread?:string;
 body:string;
 status?:NonNullable<AimpProgress['last']>['status'];
};
export type AimpConversationView={revision:string;incoming:AimpLetter[];outgoing:AimpLetter[]};
