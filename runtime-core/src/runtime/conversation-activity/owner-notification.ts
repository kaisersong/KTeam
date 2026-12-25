import {enqueueAttentionInbox} from '../../../../src/service/attention-inbox.js';
import {admitAttention,attentionFactFromActivity} from '../../../../src/service/attention-gate.js';
import type {AttentionFact} from '../../../../src/service/attention-level.js';

type ActivityNotice = {
 activityId?: string;
 kind?: string;
 at?: number;
 projection: { executionState: string; businessOutcome?: string };
};
type WatchNotice = { source?: string; preference?: string };

/** Content never contains source text, paths, prompts or credentials.
 * OS display is owned by the desktop notification gate; this adapter only hands facts over. */
export async function showActivityOwnerNotification(activity: ActivityNotice, watch?: WatchNotice): Promise<'shown' | 'suppressed' | 'failed'> {
  const fact = attentionFactFromActivity(activity, watch);
  return handOffOwnerNotification({
    key: 'activity:' + (activity.activityId ?? activity.kind ?? 'unknown') + ':' + String(activity.at ?? Date.now()),
    fact,
    title: titleFor(fact, activity),
    body: '会话中有新的工作进展，请打开原会话查看。',
    at: typeof activity.at === 'number' ? activity.at : Date.now(),
  });
}
export function showAssistantDigestOwnerNotification(): Promise<'shown' | 'suppressed' | 'failed'> {
  return Promise.resolve(handOffOwnerNotification({
    key: 'assistant-digest:' + Date.now(),
    fact: { kind: 'assistant', progress: true },
    title: 'kteam 有新的待办建议',
    body: '请打开KTeam查看新的助理建议。',
    at: Date.now(),
  }));
}
function titleFor(fact: AttentionFact, activity: ActivityNotice) {
  const terminal = ['completed', 'failed', 'cancelled'].includes(activity.projection.executionState);
  const failed = activity.projection.executionState === 'failed' || activity.projection.businessOutcome === 'error';
  if (fact.inputRequired || fact.question || fact.blocked || fact.failed) return 'kteam 工作需要你处理';
  return terminal ? failed ? 'kteam 工作执行失败' : 'kteam 工作状态已更新' : 'kteam 工作需要你处理';
}
function handOffOwnerNotification(item: { key: string; fact: AttentionFact; title: string; body: string; at: number }): 'shown' | 'suppressed' | 'failed' {
  const gate = admitAttention(item.fact, { now: item.at, enabled: true });
  if (gate.decision === 'drop') return 'suppressed';
  try {
    enqueueAttentionInbox(item);
    return 'shown';
  } catch {
    return 'failed';
  }
}
