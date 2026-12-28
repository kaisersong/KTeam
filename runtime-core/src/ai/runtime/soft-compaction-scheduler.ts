import { isDeepStrictEqual } from 'node:util';
import type { CompactionPlan } from './usage.js';
import { planCompaction } from './usage.js';

type SoftCompactionMessage = {
  role: 'user' | 'assistant';
  content: Array<{ type: string; id?: string; tool_use_id?: string }>;
};

export const DEFAULT_SOFT_COMPACTION_THRESHOLD = 0.60;
export const DEFAULT_SOFT_COMPACTION_COOLDOWN_MS = 1_000;
export const MAX_SOFT_COMPACTION_COOLDOWN_MS = 30_000;

export type SoftCompactionSummarize = (messages: SoftCompactionMessage[], signal: AbortSignal) => Promise<string>;

export type SoftCompactionCommitStatus =
  | 'idle'
  | 'pending'
  | 'committed'
  | 'discarded';

export interface SoftCompactionCommitResult {
  status: SoftCompactionCommitStatus;
  reason?: 'running' | 'failed' | 'aborted' | 'conflict' | 'no_gain' | 'cooldown';
}

export interface SoftCompactionScheduleInput {
  messages: SoftCompactionMessage[];
  revision: number;
  inputTokens: number;
  contextWindow: number;
  threshold?: number;
  pendingApproval?: boolean;
  unpairedToolUse?: boolean;
  summarize: SoftCompactionSummarize;
  keepRecent?: number;
  now?: number;
}

export interface SoftCompactionReadyCandidate {
  baseRevision: number;
  messages: SoftCompactionMessage[];
  plan: CompactionPlan;
  summaryText: string;
}

interface SoftCompactionCandidate {
  abort: AbortController;
  baseRevision: number;
  messages: SoftCompactionMessage[];
  plan: CompactionPlan;
  status: 'running' | 'ready' | 'failed' | 'aborted';
  summaryText?: string;
  promise: Promise<void>;
}

export function hasUnpairedToolUse(messages: readonly SoftCompactionMessage[]): boolean {
  const pending = new Set<string>();
  for (const message of messages) {
    for (const block of message.content ?? []) {
      if (block.type === 'tool_use' && typeof block.id === 'string') pending.add(block.id);
      if (block.type === 'tool_result' && typeof block.tool_use_id === 'string') pending.delete(block.tool_use_id);
    }
  }
  return pending.size > 0;
}

export function shouldTriggerSoftCompaction(
  inputTokens: number,
  contextWindow: number,
  threshold = DEFAULT_SOFT_COMPACTION_THRESHOLD,
): boolean {
  if (!Number.isFinite(inputTokens) || !Number.isFinite(contextWindow) || contextWindow <= 0) return false;
  if (!Number.isFinite(threshold) || threshold <= 0) return false;
  return inputTokens / contextWindow >= threshold;
}

export function prefixUnchanged(live: readonly SoftCompactionMessage[], snapshot: readonly SoftCompactionMessage[]): boolean {
  if (live.length < snapshot.length) return false;
  return isDeepStrictEqual(live.slice(0, snapshot.length), snapshot);
}

export class SoftCompactionScheduler {
  private candidate: SoftCompactionCandidate | undefined;
  private cooldownUntil = 0;
  private failures = 0;
  private readonly cooldownMs: number;
  private readonly maxCooldownMs: number;
  private now: () => number;

  constructor(options: {
    cooldownMs?: number;
    maxCooldownMs?: number;
    now?: () => number;
  } = {}) {
    this.cooldownMs = options.cooldownMs ?? DEFAULT_SOFT_COMPACTION_COOLDOWN_MS;
    this.maxCooldownMs = options.maxCooldownMs ?? MAX_SOFT_COMPACTION_COOLDOWN_MS;
    this.now = options.now ?? Date.now;
  }

  get inFlight(): boolean {
    return this.candidate?.status === 'running';
  }

  get coolingDown(): boolean {
    return this.now() < this.cooldownUntil;
  }

  abort(): void {
    if (!this.candidate) return;
    if (this.candidate.status === 'running') {
      this.candidate.status = 'aborted';
      this.candidate.abort.abort();
    }
    this.candidate = undefined;
    this.armCooldown();
  }

  maybeSchedule(input: SoftCompactionScheduleInput): boolean {
    if (this.inFlight) return false;
    if (this.candidate?.status === 'ready') return false;
    if (this.coolingDown) return false;
    if (input.pendingApproval) return false;
    if (input.unpairedToolUse ?? hasUnpairedToolUse(input.messages)) return false;
    if (!shouldTriggerSoftCompaction(input.inputTokens, input.contextWindow, input.threshold ?? DEFAULT_SOFT_COMPACTION_THRESHOLD)) {
      return false;
    }

    const messages = structuredClone(input.messages);
    const plan = planCompaction(messages, input.revision, input.keepRecent ?? 2);
    if (plan.invalidReason || plan.replacedMessages <= 0) return false;

    const abort = new AbortController();
    const candidate: SoftCompactionCandidate = {
      abort,
      baseRevision: input.revision,
      messages,
      plan,
      status: 'running',
      promise: Promise.resolve(),
    };
    candidate.promise = Promise.resolve()
      .then(() => input.summarize(structuredClone(plan.messagesToSummarize), abort.signal))
      .then(summaryText => {
        if (candidate.status !== 'running') return;
        if (abort.signal.aborted) {
          candidate.status = 'aborted';
          return;
        }
        candidate.summaryText = typeof summaryText === 'string' ? summaryText : '';
        candidate.status = 'ready';
      })
      .catch(() => {
        if (candidate.status === 'running') candidate.status = abort.signal.aborted ? 'aborted' : 'failed';
      });
    this.candidate = candidate;
    return true;
  }

  /** Never waits for a still-running background job. */
  takeReadyCandidate(liveMessages: readonly Message[]): SoftCompactionReadyCandidate | SoftCompactionCommitResult {
    const candidate = this.candidate;
    if (!candidate) return { status: 'idle' };
    if (candidate.status === 'running') return { status: 'pending', reason: 'running' };
    if (candidate.status === 'failed' || candidate.status === 'aborted') {
      const reason = candidate.status;
      this.candidate = undefined;
      this.armCooldown();
      return { status: 'discarded', reason };
    }
    if (!candidate.summaryText?.trim() || !prefixUnchanged(liveMessages, candidate.messages)) {
      this.candidate = undefined;
      this.armCooldown();
      return { status: 'discarded', reason: candidate.summaryText?.trim() ? 'conflict' : 'failed' };
    }
    const ready: SoftCompactionReadyCandidate = {
      baseRevision: candidate.baseRevision,
      messages: candidate.messages,
      plan: candidate.plan,
      summaryText: candidate.summaryText,
    };
    this.candidate = undefined;
    this.failures = 0;
    this.cooldownUntil = 0;
    return ready;
  }

  discardReady(reason: SoftCompactionCommitResult['reason'] = 'conflict'): SoftCompactionCommitResult {
    this.candidate = undefined;
    this.armCooldown();
    return { status: 'discarded', reason };
  }

  noteCommitFailure(): void {
    this.armCooldown();
  }

  async waitForIdle(): Promise<void> {
    const pending = this.candidate?.promise;
    if (pending) await pending;
  }

  private armCooldown(): void {
    this.failures += 1;
    const delay = Math.min(this.maxCooldownMs, this.cooldownMs * (2 ** Math.max(0, this.failures - 1)));
    this.cooldownUntil = this.now() + delay;
  }
}
