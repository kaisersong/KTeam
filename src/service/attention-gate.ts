import {attentionLevel,type AttentionFact,type AttentionLevel} from './attention-level.js';

export const L2_BATCH_MS=2000;
export const TYPING_HOLD_MS=3000;
export const NOTIFICATION_RATE_LIMIT=3;
export const NOTIFICATION_RATE_WINDOW_MS=60000;

export interface AttentionGateContext {
 now:number;
 enabled?:boolean;
 quiet?:boolean;
 foreground?:boolean;
 typing?:boolean;
 l2WindowStartedAt?:number;
 attemptsInLastMinute?:number;
 applyRateLimit?:boolean;
}

export interface AttentionGateResult {
 level:AttentionLevel;
 decision:'drop'|'defer'|'admit';
 reason?:'l0'|'disabled'|'quiet'|'foreground'|'typing'|'l2_batch'|'rate_limited';
}

/** Single interrupt gate. Classification plus DND, foreground, typing deferral, L2 batching and optional rate limit. */
export function admitAttention(fact:AttentionFact,context:AttentionGateContext):AttentionGateResult {
 const level=attentionLevel(fact);
 if(level==='L0')return {level,decision:'drop',reason:'l0'};
 if(context.enabled===false)return {level,decision:'defer',reason:'disabled'};
 if(context.quiet===true)return {level,decision:'defer',reason:'quiet'};
 if(context.foreground===true)return {level,decision:'defer',reason:'foreground'};
 if(level==='L1'&&context.typing===true)return {level,decision:'defer',reason:'typing'};
 if(level==='L2'){
  const started=context.l2WindowStartedAt;
  if(started===undefined||context.now-started<L2_BATCH_MS)return {level,decision:'defer',reason:'l2_batch'};
 }
 if(context.applyRateLimit===true&&(context.attemptsInLastMinute??0)>=NOTIFICATION_RATE_LIMIT)
  return {level,decision:'defer',reason:'rate_limited'};
 return {level,decision:'admit'};
}

export function attentionFactFromActivity(activity:{kind?:string;projection?:{executionState?:string;businessOutcome?:string}},watch?:{source?:string;preference?:string}):AttentionFact {
 const kind=activity.kind??'';
 const executionState=activity.projection?.executionState;
 const failed=executionState==='failed'||activity.projection?.businessOutcome==='error';
 return {
  kind,
  executionState,
  question:kind==='input_required'||executionState==='input_required',
  inputRequired:kind==='input_required'||executionState==='input_required',
  blocked:kind==='blocked'||executionState==='blocked',
  failed:kind==='failed'||failed,
  completed:kind==='completed'||executionState==='completed',
  progress:kind==='progress'||kind==='started'||kind==='heartbeat',
  peer:watch?.source==='agent_group',
 };
}
