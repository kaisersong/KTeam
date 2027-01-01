import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export type RoomState = 'active' | 'tripped_paused' | 'archiving' | 'archived';
export type CleanupState = 'none' | 'pending' | 'confirmed' | 'failed' | 'quarantined';
export type MemberRole = 'lead' | 'worker' | 'verifier';
export type MemberStatus =
  | 'suspended'
  | 'queued'
  | 'admitting'
  | 'restoring'
  | 'running'
  | 'settling'
  | 'suspending'
  | 'failed_retryable'
  | 'failed_side_effect'
  | 'cleanup_blocked'
  | 'closed';
export type MentionStatus = 'pending' | 'claimed' | 'delivered' | 'retry_wait' | 'review_required' | 'orphaned';
export type RunStatus =
  | 'running'
  | 'succeeded'
  | 'failed_retryable'
  | 'failed_side_effect'
  | 'aborted'
  | 'review_required';
export type LeaseState = 'free' | 'held' | 'frozen' | 'quarantined';
export type WriteIntentStatus = 'started' | 'write_confirmed' | 'write_failed';
export type BoardSection =
  | 'goal'
  | 'non_goals'
  | 'acceptance_criteria'
  | 'contract'
  | 'artifact'
  | 'defect'
  | 'accept';
export type BoardOp = 'append' | 'resolve' | 'claim_fixed';

export interface SwarmRoomRow {
  roomId: string;
  rootTaskId: string;
  workspaceId: string;
  leadMemberId: string;
  state: RoomState;
  cleanupState: CleanupState;
  roomGeneration: number;
  wakeUsed: number;
  wakeLimit: number;
  budgetExtensionsUsed: number;
  noProgressRuns: number;
  totalBilledUsd: number;
  maxRoomBilledUsd: number;
  maxRoomWallclockMs: number;
  brakeReason: string | null;
  createdAt: number;
  archivedAt: number | null;
}

export interface SwarmMemberRow {
  roomId: string;
  memberId: string;
  role: MemberRole;
  status: MemberStatus;
  active: boolean;
  lastSeenBoardSeq: number;
}

export interface PendingMentionRow {
  mentionId: string;
  fifoSeq: number;
  roomId: string;
  targetMemberId: string;
  senderMemberId: string;
  reason: string;
  boardSeq: number | null;
  status: MentionStatus;
  runId: string | null;
  createdAt: number;
}

export interface SwarmRunRow {
  runId: string;
  roomId: string;
  memberId: string;
  roomGeneration: number;
  status: RunStatus;
  runtimeSettled: boolean;
  modelTurnCompleted: boolean;
  mentionConsumed: boolean;
  taskAccepted: boolean;
  finalResponsePresent: boolean;
  billedUsd: number;
  cachedInputTokens: number;
  uncachedInputTokens: number;
  outputTokens: number;
  ghostTokens: number;
  startedAt: number;
  endedAt: number | null;
}

export interface WorkspaceLeaseRow {
  workspaceId: string;
  roomId: string | null;
  holderMemberId: string | null;
  runId: string | null;
  fencingToken: number;
  state: LeaseState;
  writeIntentState: string;
  snapshotHead: string | null;
  acquiredAt: number | null;
}

export interface SwarmBoardEntryRow {
  roomId: string;
  seq: number;
  idempotencyKey: string;
  payloadHash: string;
  section: BoardSection;
  op: BoardOp;
  entityId: string | null;
  entityVersion: number | null;
  refSeq: number | null;
  supersedesSeq: number | null;
  author: string;
  summary: string;
  evidenceRef: string | null;
  evidenceVerified: boolean;
  createdAt: number;
}

export interface SwarmNotificationRow {
  notificationId: string;
  roomId: string;
  kind: string;
  message: string;
  detailsJson: string | null;
  createdAt: number;
}

export class SwarmLiteStore {
  readonly db: DatabaseSync;
  private txDepth = 0;
  /** Optional test hook to inject COMMIT failure in FI #5. */
  injectCommitFailureOnce = false;

  constructor(dbPathOrDir: string, options?: { directFile?: boolean }) {
    const file = options?.directFile ? dbPathOrDir : join(dbPathOrDir, 'swarm-lite.sqlite');
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode=WAL');
    this.db.exec('PRAGMA busy_timeout=3000');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS swarm_rooms (
        room_id TEXT PRIMARY KEY,
        root_task_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        lead_member_id TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('active','tripped_paused','archiving','archived')),
        cleanup_state TEXT NOT NULL CHECK(cleanup_state IN ('none','pending','confirmed','failed','quarantined')),
        room_generation INTEGER NOT NULL DEFAULT 1,
        wake_used INTEGER NOT NULL DEFAULT 0,
        wake_limit INTEGER NOT NULL DEFAULT 12,
        budget_extensions_used INTEGER NOT NULL DEFAULT 0,
        no_progress_runs INTEGER NOT NULL DEFAULT 0,
        total_billed_usd REAL NOT NULL DEFAULT 0,
        max_room_billed_usd REAL NOT NULL DEFAULT 2.0,
        max_room_wallclock_ms INTEGER NOT NULL DEFAULT 900000,
        brake_reason TEXT,
        created_at INTEGER NOT NULL,
        archived_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS swarm_root_budgets (
        root_task_id TEXT PRIMARY KEY,
        wake_used INTEGER NOT NULL DEFAULT 0,
        wake_limit INTEGER NOT NULL DEFAULT 12,
        extensions_used INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS swarm_members (
        room_id TEXT NOT NULL,
        member_id TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('lead','worker','verifier')),
        status TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        last_seen_board_seq INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(room_id, member_id)
      );

      CREATE TABLE IF NOT EXISTS swarm_mention_counters (
        room_id TEXT PRIMARY KEY,
        next_fifo INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS pending_mentions (
        mention_id TEXT PRIMARY KEY,
        fifo_seq INTEGER NOT NULL,
        room_id TEXT NOT NULL,
        target_member_id TEXT NOT NULL,
        sender_member_id TEXT NOT NULL,
        reason TEXT NOT NULL,
        board_seq INTEGER,
        status TEXT NOT NULL CHECK(status IN ('pending','claimed','delivered','retry_wait','review_required','orphaned')),
        run_id TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_pending_mentions_room_target
        ON pending_mentions(room_id, target_member_id, status, fifo_seq);

      CREATE TABLE IF NOT EXISTS swarm_runs (
        run_id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        member_id TEXT NOT NULL,
        room_generation INTEGER NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('running','succeeded','failed_retryable','failed_side_effect','aborted','review_required')),
        runtime_settled INTEGER NOT NULL DEFAULT 0,
        model_turn_completed INTEGER NOT NULL DEFAULT 0,
        mention_consumed INTEGER NOT NULL DEFAULT 0,
        task_accepted INTEGER NOT NULL DEFAULT 0,
        final_response_present INTEGER NOT NULL DEFAULT 0,
        billed_usd REAL NOT NULL DEFAULT 0,
        cached_input_tokens INTEGER NOT NULL DEFAULT 0,
        uncached_input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        ghost_tokens INTEGER NOT NULL DEFAULT 0,
        started_at INTEGER NOT NULL,
        ended_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS swarm_write_intents (
        intent_id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        tool_call_id TEXT NOT NULL,
        room_id TEXT NOT NULL,
        workspace_id TEXT NOT NULL,
        fencing_token INTEGER NOT NULL,
        tool_name TEXT NOT NULL,
        target_path TEXT,
        status TEXT NOT NULL CHECK(status IN ('started','write_confirmed','write_failed')),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workspace_write_lease (
        workspace_id TEXT PRIMARY KEY,
        room_id TEXT,
        holder_member_id TEXT,
        run_id TEXT,
        fencing_token INTEGER NOT NULL DEFAULT 0,
        state TEXT NOT NULL CHECK(state IN ('free','held','frozen','quarantined')),
        write_intent_state TEXT NOT NULL DEFAULT 'none',
        snapshot_head TEXT,
        acquired_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS swarm_board_counters (
        room_id TEXT PRIMARY KEY,
        next_seq INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS swarm_board_entries (
        room_id TEXT NOT NULL,
        seq INTEGER NOT NULL,
        idempotency_key TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        section TEXT NOT NULL,
        op TEXT NOT NULL,
        entity_id TEXT,
        entity_version INTEGER,
        ref_seq INTEGER,
        supersedes_seq INTEGER,
        author TEXT NOT NULL,
        summary TEXT NOT NULL,
        evidence_ref TEXT,
        evidence_verified INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        PRIMARY KEY(room_id, seq),
        UNIQUE(room_id, idempotency_key)
      );

      CREATE TABLE IF NOT EXISTS swarm_pair_hops (
        room_id TEXT NOT NULL,
        pair_key TEXT NOT NULL,
        last_sender TEXT NOT NULL,
        hops INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(room_id, pair_key)
      );

      CREATE TABLE IF NOT EXISTS swarm_eval_events (
        event_id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        run_id TEXT,
        kind TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS swarm_notifications (
        notification_id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        message TEXT NOT NULL,
        details_json TEXT,
        created_at INTEGER NOT NULL
      );
    `);
  }

  close(): void {
    this.db.close();
  }

  transaction<T>(fn: () => T): T {
    if (this.txDepth > 0) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    this.txDepth += 1;
    try {
      const result = fn();
      if (this.injectCommitFailureOnce) {
        this.injectCommitFailureOnce = false;
        throw new Error('INJECTED_SQLITE_COMMIT_FAILURE');
      }
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      if (this.db.isTransaction) {
        this.db.exec('ROLLBACK');
      }
      throw error;
    } finally {
      this.txDepth -= 1;
    }
  }

  recordEvent(roomId: string, kind: string, payload: Record<string, unknown>, runId?: string | null): void {
    this.db
      .prepare(
        `INSERT INTO swarm_eval_events(event_id, room_id, run_id, kind, payload_json, created_at)
         VALUES(?, ?, ?, ?, ?, ?)`,
      )
      .run(`evt_${randomUUID()}`, roomId, runId ?? null, kind, JSON.stringify(payload), Date.now());
  }

  notifyUi(roomId: string, kind: string, message: string, details?: Record<string, unknown>): void {
    this.db
      .prepare(
        `INSERT INTO swarm_notifications(notification_id, room_id, kind, message, details_json, created_at)
         VALUES(?, ?, ?, ?, ?, ?)`,
      )
      .run(
        `ntf_${randomUUID()}`,
        roomId,
        kind,
        message,
        details ? JSON.stringify(details) : null,
        Date.now(),
      );
  }

  listNotifications(roomId?: string): SwarmNotificationRow[] {
    const rows = roomId
      ? this.db
          .prepare('SELECT * FROM swarm_notifications WHERE room_id = ? ORDER BY created_at ASC, rowid ASC')
          .all(roomId)
      : this.db.prepare('SELECT * FROM swarm_notifications ORDER BY created_at ASC, rowid ASC').all();
    return (rows as Record<string, unknown>[]).map((r) => ({
      notificationId: String(r.notification_id),
      roomId: String(r.room_id),
      kind: String(r.kind),
      message: String(r.message),
      detailsJson: r.details_json ? String(r.details_json) : null,
      createdAt: Number(r.created_at),
    }));
  }

  listEvents(roomId: string, kind?: string): Array<{ eventId: string; runId: string | null; kind: string; payload: Record<string, unknown>; createdAt: number }> {
    const rows = kind
      ? this.db
          .prepare('SELECT * FROM swarm_eval_events WHERE room_id = ? AND kind = ? ORDER BY created_at ASC, rowid ASC')
          .all(roomId, kind)
      : this.db
          .prepare('SELECT * FROM swarm_eval_events WHERE room_id = ? ORDER BY created_at ASC, rowid ASC')
          .all(roomId);
    return (rows as Record<string, unknown>[]).map((r) => ({
      eventId: String(r.event_id),
      runId: r.run_id ? String(r.run_id) : null,
      kind: String(r.kind),
      payload: JSON.parse(String(r.payload_json)) as Record<string, unknown>,
      createdAt: Number(r.created_at),
    }));
  }

  getRoom(roomId: string): SwarmRoomRow | undefined {
    const r = this.db.prepare('SELECT * FROM swarm_rooms WHERE room_id = ?').get(roomId) as Record<string, unknown> | undefined;
    if (!r) return undefined;
    return {
      roomId: String(r.room_id),
      rootTaskId: String(r.root_task_id),
      workspaceId: String(r.workspace_id),
      leadMemberId: String(r.lead_member_id),
      state: r.state as RoomState,
      cleanupState: r.cleanup_state as CleanupState,
      roomGeneration: Number(r.room_generation),
      wakeUsed: Number(r.wake_used),
      wakeLimit: Number(r.wake_limit),
      budgetExtensionsUsed: Number(r.budget_extensions_used),
      noProgressRuns: Number(r.no_progress_runs),
      totalBilledUsd: Number(r.total_billed_usd),
      maxRoomBilledUsd: Number(r.max_room_billed_usd),
      maxRoomWallclockMs: Number(r.max_room_wallclock_ms),
      brakeReason: r.brake_reason ? String(r.brake_reason) : null,
      createdAt: Number(r.created_at),
      archivedAt: r.archived_at !== null && r.archived_at !== undefined ? Number(r.archived_at) : null,
    };
  }

  getMember(roomId: string, memberId: string): SwarmMemberRow | undefined {
    const r = this.db
      .prepare('SELECT * FROM swarm_members WHERE room_id = ? AND member_id = ?')
      .get(roomId, memberId) as Record<string, unknown> | undefined;
    if (!r) return undefined;
    return {
      roomId: String(r.room_id),
      memberId: String(r.member_id),
      role: r.role as MemberRole,
      status: r.status as MemberStatus,
      active: Number(r.active) === 1,
      lastSeenBoardSeq: Number(r.last_seen_board_seq),
    };
  }

  listMembers(roomId: string): SwarmMemberRow[] {
    const rows = this.db
      .prepare('SELECT * FROM swarm_members WHERE room_id = ? ORDER BY member_id ASC')
      .all(roomId) as Record<string, unknown>[];
    return rows.map((r) => ({
      roomId: String(r.room_id),
      memberId: String(r.member_id),
      role: r.role as MemberRole,
      status: r.status as MemberStatus,
      active: Number(r.active) === 1,
      lastSeenBoardSeq: Number(r.last_seen_board_seq),
    }));
  }

  listMentions(roomId: string, targetMemberId?: string): PendingMentionRow[] {
    const rows = targetMemberId
      ? this.db
          .prepare('SELECT * FROM pending_mentions WHERE room_id = ? AND target_member_id = ? ORDER BY fifo_seq ASC')
          .all(roomId, targetMemberId)
      : this.db.prepare('SELECT * FROM pending_mentions WHERE room_id = ? ORDER BY fifo_seq ASC').all(roomId);
    return (rows as Record<string, unknown>[]).map((r) => ({
      mentionId: String(r.mention_id),
      fifoSeq: Number(r.fifo_seq),
      roomId: String(r.room_id),
      targetMemberId: String(r.target_member_id),
      senderMemberId: String(r.sender_member_id),
      reason: String(r.reason),
      boardSeq: r.board_seq !== null && r.board_seq !== undefined ? Number(r.board_seq) : null,
      status: r.status as MentionStatus,
      runId: r.run_id ? String(r.run_id) : null,
      createdAt: Number(r.created_at),
    }));
  }

  getRun(runId: string): SwarmRunRow | undefined {
    const r = this.db.prepare('SELECT * FROM swarm_runs WHERE run_id = ?').get(runId) as Record<string, unknown> | undefined;
    if (!r) return undefined;
    return {
      runId: String(r.run_id),
      roomId: String(r.room_id),
      memberId: String(r.member_id),
      roomGeneration: Number(r.room_generation),
      status: r.status as RunStatus,
      runtimeSettled: Number(r.runtime_settled) === 1,
      modelTurnCompleted: Number(r.model_turn_completed) === 1,
      mentionConsumed: Number(r.mention_consumed) === 1,
      taskAccepted: Number(r.task_accepted) === 1,
      finalResponsePresent: Number(r.final_response_present) === 1,
      billedUsd: Number(r.billed_usd),
      cachedInputTokens: Number(r.cached_input_tokens),
      uncachedInputTokens: Number(r.uncached_input_tokens),
      outputTokens: Number(r.output_tokens),
      ghostTokens: Number(r.ghost_tokens),
      startedAt: Number(r.started_at),
      endedAt: r.ended_at !== null && r.ended_at !== undefined ? Number(r.ended_at) : null,
    };
  }

  getLease(workspaceId: string): WorkspaceLeaseRow | undefined {
    const r = this.db
      .prepare('SELECT * FROM workspace_write_lease WHERE workspace_id = ?')
      .get(workspaceId) as Record<string, unknown> | undefined;
    if (!r) return undefined;
    return {
      workspaceId: String(r.workspace_id),
      roomId: r.room_id ? String(r.room_id) : null,
      holderMemberId: r.holder_member_id ? String(r.holder_member_id) : null,
      runId: r.run_id ? String(r.run_id) : null,
      fencingToken: Number(r.fencing_token),
      state: r.state as LeaseState,
      writeIntentState: String(r.write_intent_state),
      snapshotHead: r.snapshot_head ? String(r.snapshot_head) : null,
      acquiredAt: r.acquired_at !== null && r.acquired_at !== undefined ? Number(r.acquired_at) : null,
    };
  }

  listBoardEntries(roomId: string, afterSeq = 0): SwarmBoardEntryRow[] {
    const rows = this.db
      .prepare('SELECT * FROM swarm_board_entries WHERE room_id = ? AND seq > ? ORDER BY seq ASC')
      .all(roomId, afterSeq) as Record<string, unknown>[];
    return rows.map((r) => ({
      roomId: String(r.room_id),
      seq: Number(r.seq),
      idempotencyKey: String(r.idempotency_key),
      payloadHash: String(r.payload_hash),
      section: r.section as BoardSection,
      op: r.op as BoardOp,
      entityId: r.entity_id ? String(r.entity_id) : null,
      entityVersion: r.entity_version !== null && r.entity_version !== undefined ? Number(r.entity_version) : null,
      refSeq: r.ref_seq !== null && r.ref_seq !== undefined ? Number(r.ref_seq) : null,
      supersedesSeq: r.supersedes_seq !== null && r.supersedes_seq !== undefined ? Number(r.supersedes_seq) : null,
      author: String(r.author),
      summary: String(r.summary),
      evidenceRef: r.evidence_ref ? String(r.evidence_ref) : null,
      evidenceVerified: Number(r.evidence_verified) === 1,
      createdAt: Number(r.created_at),
    }));
  }
}
