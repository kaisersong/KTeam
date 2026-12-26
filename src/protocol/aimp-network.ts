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
