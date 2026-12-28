export type AttentionLevel='L0'|'L1'|'L2';

/** Facts used only for interrupt classification. Callers never supply a level. */
export interface AttentionFact {
 kind?:string;
 question?:boolean;
 approval?:boolean;
 blocked?:boolean;
 failed?:boolean;
 completed?:boolean;
 accepted?:boolean;
 deliveryAccepted?:boolean;
 progress?:boolean;
 peer?:boolean;
 routine?:boolean;
 unchanged?:boolean;
 inputRequired?:boolean;
 executionState?:string;
 taskState?:string;
}

const terminalKinds=new Set(['completed','failed','cancelled','delivered']);
const terminalStates=new Set(['completed','failed','cancelled']);

/** Pure interrupt classification. L2 needs a person; L1 is ordinary progress; L0 stays silent. */
export function attentionLevel(fact:AttentionFact):AttentionLevel {
 const kind=fact.kind??'';
 const state=fact.executionState??'';
 const accepted=fact.accepted===true||fact.deliveryAccepted===true||fact.taskState==='accepted';
 const question=fact.question===true||fact.inputRequired===true||kind==='question'||kind==='input_required'||state==='input_required';
 const approval=fact.approval===true||kind==='approval';
 const blocked=fact.blocked===true||fact.failed===true||kind==='blocked'||kind==='failed'||state==='blocked'||state==='failed';
 if(question||approval||blocked||accepted)return 'L2';
 if(fact.routine===true&&fact.unchanged===true)return 'L0';
 if(kind==='heartbeat')return 'L0';
 const terminal=fact.completed===true||terminalKinds.has(kind)||terminalStates.has(state);
 if(fact.peer===true&&!terminal)return 'L0';
 if(terminal||kind==='cancelled'||state==='cancelled')return 'L1';
 if(fact.progress===true||kind==='progress'||kind==='started'||kind==='heartbeat'||kind==='assistant'||state==='running'||state==='queued'||state==='accepted')
  return fact.peer===true?'L0':'L1';
 return 'L0';
}
