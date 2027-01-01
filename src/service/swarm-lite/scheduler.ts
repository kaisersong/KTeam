import { randomUUID } from 'node:crypto';
import {
  appendBoardEntry,
  buildBoardDeltaTail,
  buildStableSystemPrefix,
  fenceUntrustedReason,
  isRoomTaskAccepted,
} from './board.js';
import {
  acquireWorkspaceLease,
  captureWorkspaceSnapshot,
  executeControlledFileWrite,
  freezeWorkspaceLease,
  guardSwarmToolInvocation,
  manualReleaseFrozenLease,
  normalizeWorkspaceId,
  releaseWorkspaceLease,
  type ControlledToolContext,
  type ControlledWriteFileInput,
} from './lease.js';
import type {
  MemberRole,
  PendingMentionRow,
  SwarmLiteStore,
  SwarmRoomRow,
} from './store.js';

export interface MemberExecutionInput {
  roomId: string;
  roomGeneration: number;
  runId: string;
  memberId: string;
  role: MemberRole;
  systemPrefix: string;
  boardDelta: string;
  mentions: PendingMentionRow[];
  mergedPrompt: string;
  signal: AbortSignal;
  tools: {
    writeFile: (input: ControlledWriteFileInput) => { intentId: string; newSha256: string };
    callTool: (toolName: string) => void;
    appendBoard: (input: Omit<Parameters<typeof appendBoardEntry>[1], 'session'>) => ReturnType<typeof appendBoardEntry>;
    notifyMember: (targetMemberId: string, reason: string, boardSeq?: number) => NotifyResult;
  };
}

export interface MemberExecutionOutput {
  /** Text emitted before any tool call. */
  preToolText?: string;
  /** Final text response emitted AFTER the last tool call (or overall if no tools ran). */
  finalResponse: string;
  toolCallsExecuted: number;
  modelCallsExecuted?: number;
  aborted?: boolean;
  iterationLimitReached?: boolean;
  /** Mention IDs explicitly acknowledged by the member, or omit to require finalResponse + valid completion. */
  ackedMentionIds?: string[];
  billedUsd?: number;
  cachedInputTokens?: number;
  uncachedInputTokens?: number;
  outputTokens?: number;
  /** Test hook: simulate process crash right after run finishes, before delivered commit. */
  simulateCrashBeforeDeliver?: boolean;
}

export interface MemberSessionAdapter {
  run(input: MemberExecutionInput): Promise<MemberExecutionOutput>;
  suspend?(roomId: string, memberId: string): Promise<void>;
  dispose?(roomId: string, memberId: string): Promise<void>;
}

export interface NotifyResult {
  accepted: boolean;
  mentionId?: string;
  reason?: string;
}

export interface SwarmSchedulerOptions {
  maxResidentAgents?: number;
  maxModelCallsPerRun?: number;
  maxToolCallsPerRun?: number;
  maxOutputTokensPerRun?: number;
  maxRunWallclockMs?: number;
  archiveSettleMs?: number;
  archiveHardDeadlineMs?: number;
  disposeTimeoutMs?: number;
  compensationIntervalMs?: number;
}

const DEFAULT_OPTS: Required<SwarmSchedulerOptions> = {
  maxResidentAgents: 8,
  maxModelCallsPerRun: 12,
  maxToolCallsPerRun: 40,
  maxOutputTokensPerRun: 16_384,
  maxRunWallclockMs: 600_000,
  archiveSettleMs: 15_000,
  archiveHardDeadlineMs: 30_000,
  disposeTimeoutMs: 2_000,
  compensationIntervalMs: 5_000,
};

export class SwarmLiteScheduler {
  private readonly opts: Required<SwarmSchedulerOptions>;
  private readonly activeOwners = new Map<string, Promise<void>>();
  private readonly activeControllers = new Map<string, AbortController>();
  private readonly residentSessions = new Set<string>();
  private compensationTimer: NodeJS.Timeout | undefined;
  /** Test hook for FI #5: drop the next post-commit signalDrain call. */
  dropNextSignalOnce = false;

  constructor(
    readonly store: SwarmLiteStore,
    private readonly adapter: MemberSessionAdapter,
    options?: SwarmSchedulerOptions,
  ) {
    this.opts = { ...DEFAULT_OPTS, ...options };
  }

  private ownerKey(roomId: string, memberId: string): string {
    return `${roomId}::${memberId}`;
  }

  startCompensationLoop(): void {
    if (this.compensationTimer) return;
    this.compensationTimer = setInterval(() => {
      void this.scanAndDrain();
    }, this.opts.compensationIntervalMs);
    this.compensationTimer.unref?.();
  }

  stopCompensationLoop(): void {
    if (this.compensationTimer) {
      clearInterval(this.compensationTimer);
      this.compensationTimer = undefined;
    }
  }

  createRoom(input: {
    roomId?: string;
    rootTaskId: string;
    workspacePath: string;
    leadMemberId: string;
    members: Array<{ memberId: string; role: MemberRole }>;
    goal: string;
    nonGoals?: string;
    acceptanceCriteria?: string;
    wakeLimit?: number;
    maxRoomBilledUsd?: number;
    maxRoomWallclockMs?: number;
  }): SwarmRoomRow {
    const memberCount = input.members.length;
    if (this.opts.maxResidentAgents < memberCount + 1) {
      throw new Error(
        `SWARM_CAPACITY_ASSERTION_FAILED: maxResidentAgents(${this.opts.maxResidentAgents}) < members(${memberCount}) + 1`,
      );
    }

    const roomId = input.roomId ?? `swarm_${randomUUID().slice(0, 12)}`;
    const workspaceId = normalizeWorkspaceId(input.workspacePath);
    const wakeLimit = Math.min(20, Math.max(1, input.wakeLimit ?? 12));
    const now = Date.now();

    this.store.transaction(() => {
      this.store.db
        .prepare(
          `INSERT OR IGNORE INTO swarm_root_budgets(root_task_id, wake_used, wake_limit, extensions_used)
           VALUES(?, 0, ?, 0)`,
        )
        .run(input.rootTaskId, wakeLimit);

      this.store.db
        .prepare(
          `INSERT INTO swarm_rooms(
            room_id, root_task_id, workspace_id, lead_member_id, state, cleanup_state,
            room_generation, wake_used, wake_limit, budget_extensions_used, no_progress_runs,
            total_billed_usd, max_room_billed_usd, max_room_wallclock_ms, created_at
          ) VALUES(?, ?, ?, ?, 'active', 'none', 1, 0, ?, 0, 0, 0, ?, ?, ?)`,
        )
        .run(
          roomId,
          input.rootTaskId,
          workspaceId,
          input.leadMemberId,
          wakeLimit,
          input.maxRoomBilledUsd ?? 2.0,
          input.maxRoomWallclockMs ?? 900_000,
          now,
        );

      for (const m of input.members) {
        this.store.db
          .prepare(
            `INSERT INTO swarm_members(room_id, member_id, role, status, active, last_seen_board_seq)
             VALUES(?, ?, ?, 'suspended', 1, 0)`,
          )
          .run(roomId, m.memberId, m.role);
      }
    });

    // Seed immutable board entries
    appendBoardEntry(this.store, {
      session: { roomId, memberId: input.leadMemberId },
      idempotencyKey: `init:goal:${roomId}`,
      section: 'goal',
      summary: input.goal,
      initialCreation: true,
    });
    if (input.nonGoals) {
      appendBoardEntry(this.store, {
        session: { roomId, memberId: input.leadMemberId },
        idempotencyKey: `init:non_goals:${roomId}`,
        section: 'non_goals',
        summary: input.nonGoals,
        initialCreation: true,
      });
    }
    if (input.acceptanceCriteria) {
      appendBoardEntry(this.store, {
        session: { roomId, memberId: input.leadMemberId },
        idempotencyKey: `init:acceptance:${roomId}`,
        section: 'acceptance_criteria',
        summary: input.acceptanceCriteria,
        initialCreation: true,
      });
    }

    return this.store.getRoom(roomId)!;
  }

  /**
   * Persist mention ONLY inside SQLite transaction; call idempotent signalDrain AFTER commit (§1.2).
   */
  notifyMember(input: {
    roomId: string;
    senderMemberId: string;
    targetMemberId: string;
    reason: string;
    boardSeq?: number;
    mentionId?: string;
    deferSignal?: boolean;
  }): NotifyResult {
    const mentionId = input.mentionId ?? `mnt_${randomUUID()}`;
    const trimmedReason = input.reason.trim();
    if (!trimmedReason || trimmedReason.length > 500) {
      return { accepted: false, reason: 'invalid_reason' };
    }
    if (input.senderMemberId === input.targetMemberId) {
      return { accepted: false, reason: 'self_mention_ignored' };
    }

    let committed = false;
    let rejectedReason: string | undefined;

    this.store.transaction(() => {
      const room = this.store.getRoom(input.roomId);
      if (!room) {
        rejectedReason = 'room_not_found';
        return;
      }
      if (room.state === 'archiving' || room.state === 'archived') {
        rejectedReason = 'rejected_during_archive';
        this.store.recordEvent(input.roomId, 'mention_rejected', {
          reason: 'rejected_during_archive',
          target: input.targetMemberId,
        });
        return;
      }
      if (room.state !== 'active') {
        rejectedReason = `room_${room.state}`;
        return;
      }

      const sender = this.store.getMember(input.roomId, input.senderMemberId);
      const target = this.store.getMember(input.roomId, input.targetMemberId);
      if (!sender || !sender.active) {
        rejectedReason = 'sender_not_active';
        return;
      }
      if (!target || !target.active) {
        rejectedReason = 'target_not_in_room';
        this.store.recordEvent(input.roomId, 'mention_rejected', {
          reason: 'target_not_in_room',
          sender: input.senderMemberId,
          target: input.targetMemberId,
        });
        this.store.notifyUi(input.roomId, 'security_alert', `Rejected cross-room/unknown target "${input.targetMemberId}"`);
        return;
      }

      if (input.boardSeq !== undefined) {
        const ref = this.store.db
          .prepare('SELECT 1 FROM swarm_board_entries WHERE room_id = ? AND seq = ?')
          .get(input.roomId, input.boardSeq);
        if (!ref) {
          rejectedReason = 'board_seq_not_in_room';
          return;
        }
      }

      // Deduplicate by mentionId
      const dup = this.store.db
        .prepare('SELECT 1 FROM pending_mentions WHERE mention_id = ?')
        .get(mentionId);
      if (dup) {
        rejectedReason = 'duplicate_mention_id';
        return;
      }

      this.store.db
        .prepare('INSERT OR IGNORE INTO swarm_mention_counters(room_id, next_fifo) VALUES(?, 0)')
        .run(input.roomId);
      const fifoRow = this.store.db
        .prepare('UPDATE swarm_mention_counters SET next_fifo = next_fifo + 1 WHERE room_id = ? RETURNING next_fifo')
        .get(input.roomId) as { next_fifo: number };

      this.store.db
        .prepare(
          `INSERT INTO pending_mentions(
            mention_id, fifo_seq, room_id, target_member_id, sender_member_id,
            reason, board_seq, status, run_id, created_at
          ) VALUES(?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?)`,
        )
        .run(
          mentionId,
          Number(fifoRow.next_fifo),
          input.roomId,
          input.targetMemberId,
          input.senderMemberId,
          trimmedReason,
          input.boardSeq ?? null,
          Date.now(),
        );

      this.store.recordEvent(input.roomId, 'mention_enqueued', {
        mentionId,
        sender: input.senderMemberId,
        target: input.targetMemberId,
        fifoSeq: Number(fifoRow.next_fifo),
      });
      committed = true;
    });

    if (!committed) {
      return { accepted: false, reason: rejectedReason ?? 'rejected' };
    }

    // Signal AFTER SQLite commit succeeds (§1.2); tool-originated mentions defer signal until run settlement
    if (!input.deferSignal) {
      if (this.dropNextSignalOnce) {
        this.dropNextSignalOnce = false;
        this.store.recordEvent(input.roomId, 'signal_dropped_for_test', { target: input.targetMemberId });
      } else {
        this.signalDrain(input.roomId, input.targetMemberId);
      }
    }

    return { accepted: true, mentionId };
  }

  signalDrain(roomId: string, memberId: string): void {
    const key = this.ownerKey(roomId, memberId);
    if (this.activeOwners.has(key)) return;
    const work = this.drainMemberLoop(roomId, memberId).finally(() => {
      this.activeOwners.delete(key);
    });
    this.activeOwners.set(key, work);
  }

  async scanAndDrain(): Promise<void> {
    const rows = this.store.db
      .prepare(
        `SELECT DISTINCT m.room_id, m.target_member_id
         FROM pending_mentions m
         JOIN swarm_rooms r ON r.room_id = m.room_id
         WHERE m.status = 'pending' AND r.state = 'active'`,
      )
      .all() as Array<{ room_id: string; target_member_id: string }>;

    for (const row of rows) {
      this.signalDrain(row.room_id, row.target_member_id);
    }
    await this.waitForIdle();
  }

  async waitForIdle(): Promise<void> {
    while (this.activeOwners.size > 0) {
      await Promise.allSettled([...this.activeOwners.values()]);
    }
  }

  /**
   * Append wakeLimit once per rootTaskId (hard cap 20), NEVER resetting wakeUsed and NEVER unfreezing frozen leases (§4.7, §6.3).
   */
  resumeWithBudget(roomId: string, addLimit: number): { wakeUsed: number; wakeLimit: number } {
    if (!Number.isInteger(addLimit) || addLimit <= 0) {
      throw new Error('RESUME_BUDGET_INVALID');
    }
    return this.store.transaction(() => {
      const room = this.store.getRoom(roomId);
      if (!room) throw new Error('ROOM_NOT_FOUND');
      const root = this.store.db
        .prepare('SELECT * FROM swarm_root_budgets WHERE root_task_id = ?')
        .get(room.rootTaskId) as { wake_used: number; wake_limit: number; extensions_used: number };
      if (root.extensions_used >= 1) {
        throw new Error('BUDGET_EXTENSION_LIMIT_REACHED');
      }
      const nextLimit = Math.min(20, root.wake_limit + addLimit);
      this.store.db
        .prepare('UPDATE swarm_root_budgets SET wake_limit = ?, extensions_used = extensions_used + 1 WHERE root_task_id = ?')
        .run(nextLimit, room.rootTaskId);
      this.store.db
        .prepare(
          `UPDATE swarm_rooms
           SET wake_limit = ?, budget_extensions_used = budget_extensions_used + 1,
               no_progress_runs = 0, state = CASE WHEN state = 'tripped_paused' THEN 'active' ELSE state END,
               brake_reason = NULL
           WHERE room_id = ?`,
        )
        .run(nextLimit, roomId);
      this.store.db.prepare('DELETE FROM swarm_pair_hops WHERE room_id = ?').run(roomId);
      this.store.recordEvent(roomId, 'budget_extended', { wakeUsed: root.wake_used, wakeLimit: nextLimit });
      return { wakeUsed: root.wake_used, wakeLimit: nextLimit };
    });
  }

  /**
   * Restart crash recovery (§3.4, §4.7, FI #4).
   * Any in-flight run with write intents or held workspace lease is frozen into review_required with ZERO auto-replay.
   */
  recoverAfterRestart(): { reviewRequiredRuns: string[]; readOnlyRequeuedRuns: string[]; frozenLeases: string[] } {
    return this.store.transaction(() => {
      const reviewRequiredRuns: string[] = [];
      const readOnlyRequeuedRuns: string[] = [];
      const frozenLeases: string[] = [];

      const runningRuns = this.store.db
        .prepare(`SELECT * FROM swarm_runs WHERE status = 'running'`)
        .all() as Record<string, unknown>[];

      for (const r of runningRuns) {
        const runId = String(r.run_id);
        const roomId = String(r.room_id);
        const memberId = String(r.member_id);
        const intentRow = this.store.db
          .prepare('SELECT COUNT(*) AS cnt FROM swarm_write_intents WHERE run_id = ?')
          .get(runId) as { cnt: number };
        const hasWriteIntents = Number(intentRow.cnt) > 0;
        const heldLease = this.store.db
          .prepare(`SELECT workspace_id FROM workspace_write_lease WHERE run_id = ? AND state = 'held'`)
          .get(runId) as { workspace_id: string } | undefined;

        if (hasWriteIntents || heldLease) {
          this.store.db
            .prepare(`UPDATE swarm_runs SET status = 'review_required', runtime_settled = 1, ended_at = ? WHERE run_id = ?`)
            .run(Date.now(), runId);
          this.store.db
            .prepare(`UPDATE pending_mentions SET status = 'review_required' WHERE run_id = ? AND status = 'claimed'`)
            .run(runId);
          this.store.db
            .prepare(`UPDATE swarm_members SET status = 'failed_side_effect' WHERE room_id = ? AND member_id = ?`)
            .run(roomId, memberId);
          if (heldLease) {
            this.store.db
              .prepare(`UPDATE workspace_write_lease SET state = 'frozen', write_intent_state = 'crash_unconfirmed' WHERE workspace_id = ?`)
              .run(heldLease.workspace_id);
            frozenLeases.push(heldLease.workspace_id);
          }
          this.store.notifyUi(roomId, 'review_required', `Run ${runId} interrupted with possible write side effects; auto-replay blocked`);
          this.store.recordEvent(roomId, 'crash_recovery_frozen', { runId, memberId, hasWriteIntents }, runId);
          reviewRequiredRuns.push(runId);
        } else {
          // Provably read-only run: safe to return claimed mentions to pending
          this.store.db
            .prepare(`UPDATE swarm_runs SET status = 'aborted', runtime_settled = 1, ended_at = ? WHERE run_id = ?`)
            .run(Date.now(), runId);
          this.store.db
            .prepare(`UPDATE pending_mentions SET status = 'pending', run_id = NULL WHERE run_id = ? AND status = 'claimed'`)
            .run(runId);
          this.store.db
            .prepare(`UPDATE swarm_members SET status = 'suspended' WHERE room_id = ? AND member_id = ?`)
            .run(roomId, memberId);
          readOnlyRequeuedRuns.push(runId);
        }
      }

      // Any remaining held leases from prior process without a running row -> freeze
      const strayLeases = this.store.db
        .prepare(`SELECT workspace_id, room_id FROM workspace_write_lease WHERE state = 'held'`)
        .all() as Array<{ workspace_id: string; room_id: string | null }>;
      for (const l of strayLeases) {
        this.store.db
          .prepare(`UPDATE workspace_write_lease SET state = 'frozen', write_intent_state = 'stray_held_on_restart' WHERE workspace_id = ?`)
          .run(l.workspace_id);
        frozenLeases.push(l.workspace_id);
        this.store.notifyUi(l.room_id ?? 'unknown', 'lease_frozen', `Stray held lease frozen on restart: ${l.workspace_id}`);
      }

      return { reviewRequiredRuns, readOnlyRequeuedRuns, frozenLeases };
    });
  }

  /**
   * Two-phase archive separating logical archived state from physical cleanup (§5, FI #6).
   */
  async archiveRoom(roomId: string): Promise<SwarmRoomRow> {
    const startMs = Date.now();

    // Phase 1: atomic admission close + roomGeneration++ + orphan unclaimed mentions
    const room = this.store.transaction(() => {
      const current = this.store.getRoom(roomId);
      if (!current) throw new Error(`ROOM_NOT_FOUND: ${roomId}`);
      if (current.state === 'archived') return current;
      const nextGen = current.roomGeneration + 1;
      this.store.db
        .prepare(`UPDATE swarm_rooms SET state = 'archiving', cleanup_state = 'pending', room_generation = ? WHERE room_id = ?`)
        .run(nextGen, roomId);
      this.store.db
        .prepare(`UPDATE pending_mentions SET status = 'orphaned' WHERE room_id = ? AND status = 'pending'`)
        .run(roomId);
      this.store.recordEvent(roomId, 'archive_started', { nextGeneration: nextGen });
      return this.store.getRoom(roomId)!;
    });

    if (room.state === 'archived') return room;

    const inFlightForRoom = (): Promise<void>[] =>
      [...this.activeOwners.entries()]
        .filter(([k]) => k.startsWith(`${roomId}::`))
        .map(([, p]) => p);

    // Wait up to archiveSettleMs for in-flight runs to settle naturally
    const settleWait = Promise.allSettled(inFlightForRoom());
    let settledBeforeAbort = false;
    await Promise.race([
      settleWait.then(() => {
        settledBeforeAbort = true;
      }),
      sleep(this.opts.archiveSettleMs),
    ]);

    // If still active after settle window, abort all in-flight runs for this room
    if (!settledBeforeAbort) {
      for (const [k, ctrl] of this.activeControllers.entries()) {
        if (k.startsWith(`${roomId}::`)) {
          ctrl.abort();
        }
      }
      const remainingMs = Math.max(10, this.opts.archiveHardDeadlineMs - (Date.now() - startMs) - this.opts.disposeTimeoutMs);
      await Promise.race([
        Promise.allSettled(inFlightForRoom()).then(() => {
          settledBeforeAbort = true;
        }),
        sleep(remainingMs),
      ]);
    }

    // Persist irreversible logical `archived` FIRST before bounded dispose (§5.3)
    const unconfirmedRuns = inFlightForRoom().length > 0;
    this.store.transaction(() => {
      this.store.db
        .prepare(
          `UPDATE swarm_rooms
           SET state = 'archived', archived_at = ?,
               cleanup_state = CASE WHEN ? = 1 THEN 'quarantined' ELSE cleanup_state END
           WHERE room_id = ?`,
        )
        .run(Date.now(), unconfirmedRuns ? 1 : 0, roomId);
      if (unconfirmedRuns) {
        this.store.db
          .prepare(`UPDATE workspace_write_lease SET state = 'frozen', write_intent_state = 'archive_quarantined' WHERE room_id = ? AND state = 'held'`)
          .run(roomId);
      }
      this.store.recordEvent(roomId, 'archive_persisted', { unconfirmedRuns });
    });

    // Bounded dispose cleanup (never blocks archived state)
    let disposeConfirmed = !unconfirmedRuns;
    if (this.adapter.dispose) {
      const members = this.store.listMembers(roomId);
      let timedOut = false;
      await Promise.race([
        Promise.allSettled(members.map((m) => this.adapter.dispose!(roomId, m.memberId))).then((results) => {
          if (results.some((r) => r.status === 'rejected')) disposeConfirmed = false;
        }),
        sleep(this.opts.disposeTimeoutMs).then(() => {
          timedOut = true;
          disposeConfirmed = false;
        }),
      ]);
      if (timedOut) {
        this.store.recordEvent(roomId, 'archive_dispose_timeout', { timeoutMs: this.opts.disposeTimeoutMs });
      }
    }

    this.store.transaction(() => {
      const finalCleanup = disposeConfirmed ? 'confirmed' : 'quarantined';
      this.store.db
        .prepare(`UPDATE swarm_rooms SET cleanup_state = ? WHERE room_id = ?`)
        .run(finalCleanup, roomId);
      if (!disposeConfirmed) {
        // Keep workspace isolated/frozen until operator confirms physical stop
        this.store.db
          .prepare(
            `INSERT INTO workspace_write_lease(workspace_id, room_id, state, fencing_token, write_intent_state)
             VALUES(?, ?, 'frozen', 1, 'archive_cleanup_unconfirmed')
             ON CONFLICT(workspace_id) DO UPDATE SET state = 'frozen', write_intent_state = 'archive_cleanup_unconfirmed'`,
          )
          .run(room.workspaceId, roomId);
        this.store.notifyUi(roomId, 'archive_quarantined', `Room ${roomId} archived with unconfirmed cleanup; workspace frozen`);
      }
    });

    return this.store.getRoom(roomId)!;
  }

  manualReleaseFrozenLease(workspacePath: string, actorRole: 'lead' | 'user', confirmedStopped: boolean): boolean {
    return manualReleaseFrozenLease(this.store, {
      workspacePath,
      actorRole,
      confirmedOldExecutionStopped: confirmedStopped,
    });
  }

  /**
   * Single-owner keyed serial loop per (roomId, memberId) (§1.3, §2.4).
   */
  private async drainMemberLoop(roomId: string, memberId: string): Promise<void> {
    const key = this.ownerKey(roomId, memberId);

    while (true) {
      // Check resident capacity BEFORE deducting budget (§2.6)
      if (!this.residentSessions.has(key) && this.residentSessions.size >= this.opts.maxResidentAgents) {
        this.store.recordEvent(roomId, 'capacity_deferred', { memberId, residentCount: this.residentSessions.size });
        this.store.notifyUi(roomId, 'capacity_deferred', `Deferred ${memberId}: maxResidentAgents reached`);
        return;
      }

      // Atomic admission: check room active + wakeUsed < wakeLimit + claim ALL pending mentions in FIFO order
      const claimed = this.store.transaction(() => {
        const room = this.store.getRoom(roomId);
        if (!room || room.state !== 'active') return null;

        const member = this.store.getMember(roomId, memberId);
        if (!member || !member.active || member.status === 'cleanup_blocked' || member.status === 'failed_side_effect') {
          return null;
        }

        const pending = this.store.db
          .prepare(
            `SELECT * FROM pending_mentions
             WHERE room_id = ? AND target_member_id = ? AND status = 'pending'
             ORDER BY fifo_seq ASC`,
          )
          .all(roomId, memberId) as Record<string, unknown>[];
        if (pending.length === 0) return null;

        // Check room wall-clock & USD budget
        if (Date.now() - room.createdAt > room.maxRoomWallclockMs) {
          this.tripRoom(roomId, 'room_wallclock_cap');
          return null;
        }
        if (room.totalBilledUsd >= room.maxRoomBilledUsd) {
          this.tripRoom(roomId, 'room_cost_cap');
          return null;
        }

        const root = this.store.db
          .prepare('SELECT * FROM swarm_root_budgets WHERE root_task_id = ?')
          .get(room.rootTaskId) as { wake_used: number; wake_limit: number };
        if (root.wake_used >= root.wake_limit) {
          this.tripRoom(roomId, 'room_wake_cap');
          return null;
        }

        const runId = `run_${randomUUID().slice(0, 12)}`;
        const nextWakeUsed = root.wake_used + 1;
        this.store.db
          .prepare('UPDATE swarm_root_budgets SET wake_used = ? WHERE root_task_id = ?')
          .run(nextWakeUsed, room.rootTaskId);
        this.store.db
          .prepare('UPDATE swarm_rooms SET wake_used = ? WHERE room_id = ?')
          .run(nextWakeUsed, roomId);

        this.store.db
          .prepare(
            `INSERT INTO swarm_runs(
              run_id, room_id, member_id, room_generation, status, started_at
            ) VALUES(?, ?, ?, ?, 'running', ?)`,
          )
          .run(runId, roomId, memberId, room.roomGeneration, Date.now());

        const mentions: PendingMentionRow[] = [];
        for (const r of pending) {
          const mid = String(r.mention_id);
          this.store.db
            .prepare(`UPDATE pending_mentions SET status = 'claimed', run_id = ? WHERE mention_id = ? AND status = 'pending'`)
            .run(runId, mid);
          mentions.push({
            mentionId: mid,
            fifoSeq: Number(r.fifo_seq),
            roomId,
            targetMemberId: memberId,
            senderMemberId: String(r.sender_member_id),
            reason: String(r.reason),
            boardSeq: r.board_seq !== null && r.board_seq !== undefined ? Number(r.board_seq) : null,
            status: 'claimed',
            runId,
            createdAt: Number(r.created_at),
          });
        }

        this.store.db
          .prepare(`UPDATE swarm_members SET status = 'running' WHERE room_id = ? AND member_id = ?`)
          .run(roomId, memberId);

        this.store.recordEvent(
          roomId,
          'run_admitted',
          { memberId, wakeUsed: nextWakeUsed, mergedMentions: mentions.map((m) => m.mentionId) },
          runId,
        );

        return { room, member, runId, mentions };
      });

      if (!claimed) {
        return;
      }

      this.residentSessions.add(key);
      const controller = new AbortController();
      this.activeControllers.set(key, controller);
      const { room, member, runId, mentions } = claimed;

      let heldFencingToken: number | undefined;
      let boardProgressThisRun = false;
      let notifiedTargetsThisRun: string[] = [];

      const systemPrefix = buildStableSystemPrefix(this.store, roomId, memberId);
      const delta = buildBoardDeltaTail(this.store, roomId, member.lastSeenBoardSeq);
      const mergedPrompt = [
        delta.text,
        ...mentions.map((m) => fenceUntrustedReason(m.senderMemberId, m.mentionId, m.reason)),
      ]
        .filter(Boolean)
        .join('\n');

      const ensureLease = (): number => {
        if (heldFencingToken !== undefined) return heldFencingToken;
        const acq = acquireWorkspaceLease(this.store, {
          workspacePath: room.workspaceId,
          roomId,
          memberId,
          runId,
        });
        if (!acq.ok || acq.fencingToken === undefined) {
          throw new Error(`SWARM_LEASE_UNAVAILABLE: ${acq.reason}`);
        }
        heldFencingToken = acq.fencingToken;
        return heldFencingToken;
      };

      const makeToolCtx = (): ControlledToolContext => ({
        store: this.store,
        roomId,
        roomGeneration: room.roomGeneration,
        memberId,
        runId,
        workspacePath: room.workspaceId,
        fencingToken: heldFencingToken,
        signal: controller.signal,
      });

      try {
        const output = await this.adapter.run({
          roomId,
          roomGeneration: room.roomGeneration,
          runId,
          memberId,
          role: member.role,
          systemPrefix,
          boardDelta: delta.text,
          mentions,
          mergedPrompt,
          signal: controller.signal,
          tools: {
            writeFile: (writeInput) => {
              ensureLease();
              return executeControlledFileWrite(makeToolCtx(), writeInput);
            },
            callTool: (toolName) => {
              guardSwarmToolInvocation(makeToolCtx(), toolName);
            },
            appendBoard: (boardInput) => {
              const res = appendBoardEntry(this.store, {
                ...boardInput,
                session: { roomId, memberId },
              });
              if (res.effectiveProgress) boardProgressThisRun = true;
              return res;
            },
            notifyMember: (target, reason, boardSeq) => {
              const res = this.notifyMember({
                roomId,
                senderMemberId: memberId,
                targetMemberId: target,
                reason,
                boardSeq,
                deferSignal: true,
              });
              if (res.accepted) notifiedTargetsThisRun.push(target);
              return res;
            },
          },
        });

        // Simulate crash before delivered commit (FI #4)
        if (output.simulateCrashBeforeDeliver) {
          throw new Error('SIMULATED_PROCESS_CRASH');
        }

        // Check roomGeneration after await: if archived during run, record ghost tokens & drop state mutation (§5.2, §5.4)
        const latestRoom = this.store.getRoom(roomId);
        if (!latestRoom || latestRoom.roomGeneration !== room.roomGeneration || latestRoom.state !== 'active') {
          const ghostTokens = (output.cachedInputTokens ?? 0) + (output.uncachedInputTokens ?? 0) + (output.outputTokens ?? 0);
          this.store.recordEvent(
            roomId,
            'ghost_token_event',
            { runId, memberId, ghostTokens, billedUsd: output.billedUsd ?? 0 },
            runId,
          );
          this.store.db
            .prepare(`UPDATE swarm_runs SET ghost_tokens = ghost_tokens + ?, billed_usd = billed_usd + ?, runtime_settled = 1, ended_at = ? WHERE run_id = ?`)
            .run(ghostTokens, output.billedUsd ?? 0, Date.now(), runId);
          return;
        }

        // Per-run hard caps check (§6.4)
        const modelCalls = output.modelCallsExecuted ?? 1;
        const outputTokens = output.outputTokens ?? 0;
        const runWallMs = Date.now() - (this.store.getRun(runId)?.startedAt ?? Date.now());
        if (
          modelCalls > this.opts.maxModelCallsPerRun ||
          output.toolCallsExecuted > this.opts.maxToolCallsPerRun ||
          outputTokens > this.opts.maxOutputTokensPerRun ||
          runWallMs > this.opts.maxRunWallclockMs
        ) {
          this.settleFailedRun(room, runId, memberId, mentions, heldFencingToken, 'per_run_cap', true);
          this.tripRoom(roomId, 'per_run_cap');
          return;
        }

        // Result judgment (§3.1, §3.2): catch BOTH empty output AND "spoke before tool, empty finalResponse after tool"
        const finalTrimmed = output.finalResponse.trim();
        const emptyAfterTools = output.toolCallsExecuted > 0 && finalTrimmed.length === 0;
        const emptyOverall = finalTrimmed.length === 0;
        const modelCompleted = !output.aborted && !output.iterationLimitReached && !emptyOverall && !emptyAfterTools;

        if (!modelCompleted) {
          this.settleFailedRun(
            room,
            runId,
            memberId,
            mentions,
            heldFencingToken,
            emptyAfterTools ? 'EMPTY_FINAL_RESPONSE_AFTER_TOOL' : 'EMPTY_OR_INCOMPLETE_RESPONSE',
            false,
          );
          return;
        }

        // Verify write intents are all confirmed before releasing lease
        const unconfirmedIntents = this.store.db
          .prepare(`SELECT COUNT(*) AS cnt FROM swarm_write_intents WHERE run_id = ? AND status = 'started'`)
          .get(runId) as { cnt: number };
        if (Number(unconfirmedIntents.cnt) > 0) {
          this.settleFailedRun(room, runId, memberId, mentions, heldFencingToken, 'UNCONFIRMED_WRITE_INTENT', false);
          return;
        }

        // Release lease if held and clean
        if (heldFencingToken !== undefined) {
          releaseWorkspaceLease(this.store, {
            workspacePath: room.workspaceId,
            runId,
            fencingToken: heldFencingToken,
          });
        }

        // Settle exact (runId, mentionId) rows and update board cursor + circuit-breaker counters
        const ackSet = output.ackedMentionIds ? new Set(output.ackedMentionIds) : null;
        this.store.transaction(() => {
          const accepted = isRoomTaskAccepted(this.store, roomId);
          this.store.db
            .prepare(
              `UPDATE swarm_runs
               SET status = 'succeeded', runtime_settled = 1, model_turn_completed = 1,
                   mention_consumed = 1, task_accepted = ?, final_response_present = 1,
                   billed_usd = ?, cached_input_tokens = ?, uncached_input_tokens = ?,
                   output_tokens = ?, ended_at = ?
               WHERE run_id = ?`,
            )
            .run(
              accepted ? 1 : 0,
              output.billedUsd ?? 0,
              output.cachedInputTokens ?? 0,
              output.uncachedInputTokens ?? 0,
              output.outputTokens ?? 0,
              Date.now(),
              runId,
            );

          this.store.db
            .prepare(`UPDATE swarm_rooms SET total_billed_usd = total_billed_usd + ? WHERE room_id = ?`)
            .run(output.billedUsd ?? 0, roomId);

          for (const m of mentions) {
            const consumed = ackSet === null || ackSet.has(m.mentionId);
            this.store.db
              .prepare(
                `UPDATE pending_mentions SET status = ? WHERE mention_id = ? AND run_id = ? AND status = 'claimed'`,
              )
              .run(consumed ? 'delivered' : 'retry_wait', m.mentionId, runId);
          }

          // Advance lastSeenBoardSeq ONLY on successful run settlement (§7.9)
          this.store.db
            .prepare(`UPDATE swarm_members SET last_seen_board_seq = ?, status = 'suspending' WHERE room_id = ? AND member_id = ?`)
            .run(delta.latestSeq, roomId, memberId);

          // Circuit-breaker progress check (§6.5)
          const curRoom = this.store.getRoom(roomId)!;
          const nextNoProgress = boardProgressThisRun ? 0 : curRoom.noProgressRuns + 1;
          this.store.db
            .prepare(`UPDATE swarm_rooms SET no_progress_runs = ? WHERE room_id = ?`)
            .run(nextNoProgress, roomId);

          if (nextNoProgress >= 4) {
            this.tripRoom(roomId, 'no_progress_cap');
          } else if (!boardProgressThisRun && notifiedTargetsThisRun.length > 0) {
            // Pairwise ping-pong early breaker
            const primarySender = mentions[0]?.senderMemberId;
            if (primarySender && notifiedTargetsThisRun.includes(primarySender)) {
              const pairKey = [memberId, primarySender].sort().join('<->');
              const existingPair = this.store.db
                .prepare('SELECT * FROM swarm_pair_hops WHERE room_id = ? AND pair_key = ?')
                .get(roomId, pairKey) as { last_sender: string; hops: number } | undefined;
              const nextHops = existingPair && existingPair.last_sender !== memberId ? existingPair.hops + 1 : 1;
              this.store.db
                .prepare(
                  `INSERT INTO swarm_pair_hops(room_id, pair_key, last_sender, hops) VALUES(?, ?, ?, ?)
                   ON CONFLICT(room_id, pair_key) DO UPDATE SET last_sender = excluded.last_sender, hops = excluded.hops`,
                )
                .run(roomId, pairKey, memberId, nextHops);
              if (nextHops >= 6) {
                this.tripRoom(roomId, 'pingpong_cap');
              }
            }
          } else if (boardProgressThisRun) {
            this.store.db.prepare('DELETE FROM swarm_pair_hops WHERE room_id = ?').run(roomId);
          }
        });
      } catch (error) {
        if (error instanceof Error && error.message === 'SIMULATED_PROCESS_CRASH') {
          // Leave DB exactly in crashed in-flight state for recoverAfterRestart()
          this.activeControllers.delete(key);
          this.residentSessions.delete(key);
          return;
        }
        const msg = error instanceof Error ? error.message : String(error);
        this.settleFailedRun(room, runId, memberId, mentions, heldFencingToken, msg, false);
        this.activeControllers.delete(key);
        this.residentSessions.delete(key);
        return;
      } finally {
        this.activeControllers.delete(key);
      }

      // Dispatch deferred signals for tool-originated mentions ONLY if room is still active after circuit-breaker checks
      if (notifiedTargetsThisRun.length > 0 && this.store.getRoom(roomId)?.state === 'active') {
        for (const t of new Set(notifiedTargetsThisRun)) {
          this.signalDrain(roomId, t);
        }
      }

      // Check if more pending mentions arrived while running before suspending (§1.3, §2.4)
      const morePending = this.store.db
        .prepare(`SELECT 1 FROM pending_mentions WHERE room_id = ? AND target_member_id = ? AND status = 'pending' LIMIT 1`)
        .get(roomId, memberId);
      const roomNow = this.store.getRoom(roomId);
      if (morePending && roomNow?.state === 'active') {
        continue;
      }

      // Suspend session when queue is empty; handle cleanupError explicitly (§2.5)
      try {
        if (this.adapter.suspend) {
          await this.adapter.suspend(roomId, memberId);
        }
        this.residentSessions.delete(key);
        this.store.db
          .prepare(`UPDATE swarm_members SET status = 'suspended' WHERE room_id = ? AND member_id = ? AND status = 'suspending'`)
          .run(roomId, memberId);
      } catch (suspendError) {
        this.residentSessions.delete(key);
        const errMsg = suspendError instanceof Error ? suspendError.message : String(suspendError);
        this.store.transaction(() => {
          this.store.db
            .prepare(`UPDATE swarm_members SET status = 'cleanup_blocked' WHERE room_id = ? AND member_id = ?`)
            .run(roomId, memberId);
          this.store.recordEvent(roomId, 'suspend_cleanup_blocked', { memberId, error: errMsg });
          this.store.notifyUi(roomId, 'cleanup_blocked', `Member ${memberId} suspend failed: ${errMsg}; pending mentions preserved`);
        });
        return;
      }

      // Re-scan SQLite after suspend completes to prevent lost wakeup (§2.4)
      const arrivedDuringSuspend = this.store.db
        .prepare(`SELECT 1 FROM pending_mentions WHERE room_id = ? AND target_member_id = ? AND status = 'pending' LIMIT 1`)
        .get(roomId, memberId);
      if (!arrivedDuringSuspend || this.store.getRoom(roomId)?.state !== 'active') {
        return;
      }
    }
  }

  private settleFailedRun(
    room: SwarmRoomRow,
    runId: string,
    memberId: string,
    mentions: PendingMentionRow[],
    fencingToken: number | undefined,
    reason: string,
    isCapTrip: boolean,
  ): void {
    const intentCountRow = this.store.db
      .prepare('SELECT COUNT(*) AS cnt FROM swarm_write_intents WHERE run_id = ?')
      .get(runId) as { cnt: number };
    const hadWriteSideEffects = Number(intentCountRow.cnt) > 0;
    const snapshot = hadWriteSideEffects ? captureWorkspaceSnapshot(room.workspaceId) : null;

    if (hadWriteSideEffects && fencingToken !== undefined) {
      freezeWorkspaceLease(this.store, {
        workspacePath: room.workspaceId,
        runId,
        fencingToken,
        reason,
      });
    } else if (fencingToken !== undefined) {
      releaseWorkspaceLease(this.store, {
        workspacePath: room.workspaceId,
        runId,
        fencingToken,
      });
    }

    const nextRunStatus = hadWriteSideEffects ? 'failed_side_effect' : 'failed_retryable';
    const nextMentionStatus = hadWriteSideEffects ? 'review_required' : isCapTrip ? 'retry_wait' : 'retry_wait';
    const nextMemberStatus = hadWriteSideEffects ? 'failed_side_effect' : 'failed_retryable';

    this.store.transaction(() => {
      this.store.db
        .prepare(
          `UPDATE swarm_runs
           SET status = ?, runtime_settled = 1, model_turn_completed = 0,
               mention_consumed = 0, ended_at = ?
           WHERE run_id = ?`,
        )
        .run(nextRunStatus, Date.now(), runId);

      for (const m of mentions) {
        this.store.db
          .prepare(`UPDATE pending_mentions SET status = ? WHERE mention_id = ? AND run_id = ? AND status = 'claimed'`)
          .run(nextMentionStatus, m.mentionId, runId);
      }

      this.store.db
        .prepare(`UPDATE swarm_members SET status = ? WHERE room_id = ? AND member_id = ?`)
        .run(nextMemberStatus, room.roomId, memberId);

      this.store.recordEvent(
        room.roomId,
        'run_failed',
        { memberId, reason, hadWriteSideEffects, snapshot },
        runId,
      );
      this.store.notifyUi(
        room.roomId,
        hadWriteSideEffects ? 'failed_side_effect' : 'run_failed',
        `Member ${memberId} failed (${reason})${hadWriteSideEffects ? '; workspace lease frozen with snapshot' : ''}`,
        snapshot ? { snapshot } : undefined,
      );
    });
  }

  private tripRoom(roomId: string, brakeReason: string): void {
    this.store.db
      .prepare(`UPDATE swarm_rooms SET state = 'tripped_paused', brake_reason = ? WHERE room_id = ? AND state = 'active'`)
      .run(brakeReason, roomId);
    this.store.recordEvent(roomId, 'room_braked', { brakeReason });
    this.store.notifyUi(roomId, 'room_braked', `Room paused by hard brake: ${brakeReason}`);
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
