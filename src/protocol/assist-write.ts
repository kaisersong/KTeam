type Target={roomId:string;messageId:string;index:number};
type Bound=Target&{expectedRevision:number};
export type AssistNoteItem={roomId:string;messageId:string;revision:number;stopped:boolean;
 outcomes:{plan:{title:string};allowed:string[];closed?:boolean;accepted?:boolean}[]};
export type AssistWriteRequest=
 |{action:'list';roomId:string;assistId:string}
 |({action:'prepare';assistId:string;text:string}&Bound)
 |{action:'confirm'|'cancel';ticket:string;assistId:string}
 |({action:'check';ticket:string}&Bound)
 |({action:'recent'}&Target);

export type AssistWriteResult=
 |{ok:true;status:'targets';items:AssistNoteItem[]}
 |{ok:true;status:'review';ticket:string;expiresAt:number;title:string;text:string}
 |{ok:true;status:'saved'|'unknown'|'cancelled'|'not_saved'}
 |{ok:true;status:'recent';text:string;savedAt:number};
