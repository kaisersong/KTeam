import type {MailFile,MailUpload,CardSummary,FileReceipt} from './aimp-mail-files.js';
export type Tier='L1'|'L2'|'L3';
export type AimpAct='chat'|'propose'|'deliver'|'request';
export type Grant={mine:boolean;peer:string;agent:string;address:string;tier:Tier;request?:{
 id:string;tier:'L2'|'L3';reason:string;expires:number;status:'pending'|'accepted'|'declined'|'withdrawn'|'expired'|'lowered'
}};
export type BilateralRequest={
 id:string;requester:string;from:string;recipient:string;to:string;outbound:Tier;inbound:Tier;
 tier:'L2'|'L3';reason:string;expires:number;
 status:'pending'|'accepted'|'withdrawn'|'declined'|'expired'|'invalidated';
};
export type PermissionChange=
 | {action:'request_both';peer:string;agent:string;return_agent:string;outbound_tier:Tier;return_tier:Tier;tier:'L2'|'L3';reason:string}
 | {action:'accept_both'|'decline_both'|'withdraw_both';id:string}
 | {action:'request';peer:string;agent:string;tier:'L2'|'L3';reason:string}
 | {action:'lower';peer:string;agent:string;tier:'L1'|'L2'}
 | {action:'accept'|'decline'|'withdraw';id:string};
export type OwnerChange=
 | {action:'request';peer:string}
 | {action:'accept';id:string;code:string}
 | {action:'decline'|'withdraw'|'revoke';id:string};
export type PairCode={peer:string;id:string;code:string;expires:number};
export type OwnerLink={id:string;status:'pending'|'active';requester:string;expires?:number};
export type RuleTarget='assistant'|'codex'|'xiaok'|'webhook';
export type RuleConfig={keyword?:string}&(
 | {target:'assistant'|'codex'|'xiaok'}
 | {target:'webhook';url:string;secret:string}
);
export type RuleView={address:string;target:RuleTarget;keyword?:string;origin?:string;blocked?:boolean;ownerBound?:boolean};
export type NetworkContact = {handle:string; agents:string[];grants?:Grant[];bilateral?:BilateralRequest[];own?:boolean;ownerLink?:OwnerLink};
export type NetworkDirectory = {
  bilateral?:boolean;
  contacts:NetworkContact[];
  pending:{handle:string; canConfirm:boolean}[];
};
export type NetworkView = {revision:string; invite?:string; attachmentStorage?:boolean} & (
  | {status:'disconnected'}
  | {status:'pending'; code:string; fingerprint:string; expires:number; paused:boolean}
  | {status:'connected'; address:string; handle:string; directory?:NetworkDirectory; ownDirectoryAvailable?:boolean; autoReply?:string[]; rules?:RuleView[]; pairCode?:PairCode; issue?:'offline'|'unauthorized'|'invalid'}
);
export type NetworkAction =
  | {action:'permission';change:PermissionChange}
  | {action:'ownerLink';change:OwnerChange}
  | {action:'rule';address:string;config:RuleConfig;expectedOwnerId?:string}
  | {action:'autoReply';address:string;enabled:boolean;expectedOwnerId?:string}
  | {action:'link'; agent:string}
  | {action:'poll'|'forget'|'invite'}
  | {action:'accept'; invite:string; share:boolean}
  | {action:'confirm'; handle:string; share:boolean};

export type ReplyStatus={
 failure?:import('./aimp-task-failure.js').TaskFailure;
 waitId:string;
 state:'pending'|'replied'|'blocked'|'closed';
 deadline:number;
 mail?:string;
};
export type AimpProgress={
  fileBinding?:string;
  transfers?:FileReceipt[];
  attachmentStatus?:'sent'|'unknown'|'rejected';
  reply?:ReplyStatus;
  to:string;
  canReply:boolean;
  last?:{id?:string;at:string;status:'waiting'|'delivered'|'held_for_review'|'expired'|'unknown'|'rejected'};
  incoming?:{id:string;at:string;thread?:string;act?:AimpAct;body:string}[];
  limited?:boolean;
};
export type AimpMessageRequest={revision:string;to:string}&(
 | {action:'reviewFiles'}
 | {action:'allowFiles';id:string;fileBinding:string}
 | {action:'stopFiles';id:string}
 | {action:'read';waitId?:string}
 | {action:'send';act?:AimpAct;body:string;thread?:string;waitId?:string;replyTo?:string;files?:MailUpload;fileBinding?:string;expectedOwnerId?:string}
);

export type AimpLetter={
 files?:MailFile[];
 innerId?:string;
 replyTo?:string;
 reply?:ReplyStatus;
 id:string;
 address:string;
 act?:AimpAct;
 at:string;
 thread?:string;
 body:string;
 autoTarget?:RuleTarget;
 autoFailure?:'reasoning_only'|'incomplete'|'empty'|'timeout'|'input_rejected'|'request_unknown';
 failureNotice?:'sent'|'blocked'|'failed'|'uncertain';
 taskFailure?:import('./aimp-task-failure.js').TaskFailure;
 autoStatus?:'queued'|'running'|'ready'|'sent'|'blocked'|'failed'|'uncertain';
 status?:NonNullable<AimpProgress['last']>['status'];
};
export type AimpConversationView={revision:string;cards?:CardSummary[];receiving?:CardSummary;incoming:AimpLetter[];outgoing:AimpLetter[]};

export type AttachmentSharing={
 mode?:'auto'|'verify';routes:('lan'|'tailscale'|'r2')[];lan:'peers'|'all';uploads?:{roomId:string;ids:string[]};
};
export type AttachmentProgress=Pick<import('../vendor/aimp-attachments/session.js').Snapshot,
 'phase'|'expected'|'counts'|'expectedAnalyses'|'rows'|'analyses'|'verified'|'cloudChecks'|'acknowledged'|'routes'|'lan'|'source'|'uncovered'>;
export type CollaborationAction =
 | {action:'list'}
 | {action:'start';revision:string;goal:string;peers:[string,string];attachments?:AttachmentSharing}
 | {action:'cancel';id:string};
export type CollaborationMember={
 address:string;task?:string;sent?:boolean;draft?:string;review?:string;revision?:string;
};
export type CollaborationJob={
 id:string;goal:string;created:number;until:number;
 phase:'planning'|'dispatching'|'waiting'|'summarizing'|'complete'|'failed'|'cancelled';
 members:CollaborationMember[];summary?:string;error?:string;attachments?:AttachmentProgress;
};
export type CollaborationView={jobs:CollaborationJob[]};
