import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { SwarmLiteStore, WorkspaceLeaseRow } from './store.js';

const FORBIDDEN_SWARM_TOOLS = new Set(['delegate_work', 'contact_bot', 'subagent']);
const WRITE_OR_UNPROVEN_TOOLS = new Set(['file_write', 'file_edit', 'shell', 'test', 'build', 'git_commit']);
const SECRET_LINE_RE = /(\.env(\.|\b)|id_rsa|id_ed25519|\.(pem|key|p12)\b)/i;

export function normalizeWorkspaceId(workspacePath: string): string {
  return realpathSync(resolve(workspacePath));
}

export function isWorkspaceOverlapping(a: string, b: string): boolean {
  if (a === b) return true;
  return a.startsWith(b + sep) || b.startsWith(a + sep);
}

/**
 * Find any existing lease row whose canonical workspace overlaps `canonicalPath`.
 */
function findOverlappingLease(store: SwarmLiteStore, canonicalPath: string): WorkspaceLeaseRow | undefined {
  const rows = store.db.prepare('SELECT * FROM workspace_write_lease').all() as Record<string, unknown>[];
  for (const r of rows) {
    const existingId = String(r.workspace_id);
    if (isWorkspaceOverlapping(existingId, canonicalPath)) {
      return store.getLease(existingId);
    }
  }
  return undefined;
}

export interface AcquireLeaseResult {
  ok: boolean;
  workspaceId: string;
  fencingToken?: number;
  reason?: string;
}

export function acquireWorkspaceLease(
  store: SwarmLiteStore,
  input: { workspacePath: string; roomId: string; memberId: string; runId: string; snapshotHead?: string | null },
): AcquireLeaseResult {
  const canonical = normalizeWorkspaceId(input.workspacePath);
  return store.transaction(() => {
    const overlapping = findOverlappingLease(store, canonical);
    const key = overlapping?.workspaceId ?? canonical;

    if (!overlapping) {
      store.db
        .prepare(
          `INSERT INTO workspace_write_lease(
            workspace_id, room_id, holder_member_id, run_id, fencing_token,
            state, write_intent_state, snapshot_head, acquired_at
          ) VALUES(?, ?, ?, ?, 1, 'held', 'none', ?, ?)`,
        )
        .run(key, input.roomId, input.memberId, input.runId, input.snapshotHead ?? null, Date.now());
      store.recordEvent(input.roomId, 'lease_acquired', { workspaceId: key, memberId: input.memberId, fencingToken: 1 }, input.runId);
      return { ok: true, workspaceId: key, fencingToken: 1 };
    }

    // Re-entrant check by exact same runId
    if (overlapping.state === 'held' && overlapping.runId === input.runId && overlapping.roomId === input.roomId) {
      return { ok: true, workspaceId: key, fencingToken: overlapping.fencingToken };
    }

    if (overlapping.state !== 'free') {
      store.recordEvent(
        input.roomId,
        'lease_contested',
        { workspaceId: key, requestedBy: input.memberId, currentState: overlapping.state, currentHolder: overlapping.holderMemberId, currentRoom: overlapping.roomId },
        input.runId,
      );
      store.notifyUi(input.roomId, 'lease_blocked', `Workspace write lease unavailable (${overlapping.state}) for ${input.memberId}`);
      return { ok: false, workspaceId: key, reason: `LEASE_${overlapping.state.toUpperCase()}` };
    }

    const nextToken = overlapping.fencingToken + 1;
    const res = store.db
      .prepare(
        `UPDATE workspace_write_lease
         SET room_id = ?, holder_member_id = ?, run_id = ?, fencing_token = ?,
             state = 'held', write_intent_state = 'none', snapshot_head = ?, acquired_at = ?
         WHERE workspace_id = ? AND state = 'free' AND fencing_token = ?`,
      )
      .run(
        input.roomId,
        input.memberId,
        input.runId,
        nextToken,
        input.snapshotHead ?? null,
        Date.now(),
        key,
        overlapping.fencingToken,
      );
    if (res.changes !== 1) {
      return { ok: false, workspaceId: key, reason: 'LEASE_CAS_CONFLICT' };
    }
    store.recordEvent(input.roomId, 'lease_acquired', { workspaceId: key, memberId: input.memberId, fencingToken: nextToken }, input.runId);
    return { ok: true, workspaceId: key, fencingToken: nextToken };
  });
}

export function releaseWorkspaceLease(
  store: SwarmLiteStore,
  input: { workspacePath: string; runId: string; fencingToken: number },
): boolean {
  const canonical = normalizeWorkspaceId(input.workspacePath);
  return store.transaction(() => {
    const existing = findOverlappingLease(store, canonical);
    if (!existing) return false;
    // Frozen/quarantined leases NEVER auto-release
    if (existing.state !== 'held') return false;
    const res = store.db
      .prepare(
        `UPDATE workspace_write_lease
         SET state = 'free', room_id = NULL, holder_member_id = NULL, run_id = NULL,
             write_intent_state = 'none', acquired_at = NULL
         WHERE workspace_id = ? AND state = 'held' AND run_id = ? AND fencing_token = ?`,
      )
      .run(existing.workspaceId, input.runId, input.fencingToken);
    if (res.changes === 1) {
      store.recordEvent(existing.roomId ?? 'unknown', 'lease_released', { workspaceId: existing.workspaceId, fencingToken: input.fencingToken }, input.runId);
      return true;
    }
    return false;
  });
}

export function freezeWorkspaceLease(
  store: SwarmLiteStore,
  input: { workspacePath: string; runId: string; fencingToken: number; reason: string; quarantined?: boolean },
): boolean {
  const canonical = normalizeWorkspaceId(input.workspacePath);
  return store.transaction(() => {
    const existing = findOverlappingLease(store, canonical);
    if (!existing) return false;
    const nextState = input.quarantined ? 'quarantined' : 'frozen';
    const res = store.db
      .prepare(
        `UPDATE workspace_write_lease
         SET state = ?, write_intent_state = ?
         WHERE workspace_id = ? AND run_id = ? AND fencing_token = ?`,
      )
      .run(nextState, input.reason, existing.workspaceId, input.runId, input.fencingToken);
    if (res.changes === 1) {
      store.recordEvent(existing.roomId ?? 'unknown', 'lease_frozen', { workspaceId: existing.workspaceId, state: nextState, reason: input.reason, fencingToken: input.fencingToken }, input.runId);
      store.notifyUi(existing.roomId ?? 'unknown', 'lease_frozen', `Workspace lease ${nextState}: ${input.reason}`, { workspaceId: existing.workspaceId, runId: input.runId });
      return true;
    }
    return false;
  });
}

export function manualReleaseFrozenLease(
  store: SwarmLiteStore,
  input: { workspacePath: string; actorRole: 'lead' | 'user' | 'worker' | 'verifier'; confirmedOldExecutionStopped: boolean },
): boolean {
  if (input.actorRole !== 'lead' && input.actorRole !== 'user') {
    throw new Error('LEASE_MANUAL_RELEASE_UNAUTHORIZED');
  }
  if (!input.confirmedOldExecutionStopped) {
    throw new Error('LEASE_MANUAL_RELEASE_REQUIRES_STOP_CONFIRMATION');
  }
  const canonical = normalizeWorkspaceId(input.workspacePath);
  return store.transaction(() => {
    const existing = findOverlappingLease(store, canonical);
    if (!existing || (existing.state !== 'frozen' && existing.state !== 'quarantined')) {
      return false;
    }
    const nextToken = existing.fencingToken + 1;
    store.db
      .prepare(
        `UPDATE workspace_write_lease
         SET state = 'free', room_id = NULL, holder_member_id = NULL, run_id = NULL,
             fencing_token = ?, write_intent_state = 'none', acquired_at = NULL
         WHERE workspace_id = ?`,
      )
      .run(nextToken, existing.workspaceId);
    store.recordEvent(existing.roomId ?? 'unknown', 'lease_manually_released', { workspaceId: existing.workspaceId, actorRole: input.actorRole, newFencingToken: nextToken });
    return true;
  });
}

export function sha256FileOrNonexistent(filePath: string): string {
  if (!existsSync(filePath)) return 'NONEXISTENT';
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

export function captureWorkspaceSnapshot(workspacePath: string): string {
  const canonical = normalizeWorkspaceId(workspacePath);
  try {
    const status = execFileSync('git', ['status', '--short'], { cwd: canonical, timeout: 5000, maxBuffer: 64 * 1024, encoding: 'utf8' });
    const diff = execFileSync('git', ['diff', '--stat'], { cwd: canonical, timeout: 5000, maxBuffer: 64 * 1024, encoding: 'utf8' });
    const combined = `git status:\n${status}\ngit diff --stat:\n${diff}`
      .split('\n')
      .filter((line) => !SECRET_LINE_RE.test(line))
      .join('\n');
    return combined.slice(0, 8192);
  } catch {
    return `non-git workspace snapshot unavailable (${canonical})`;
  }
}

export interface ControlledToolContext {
  store: SwarmLiteStore;
  roomId: string;
  roomGeneration: number;
  memberId: string;
  runId: string;
  workspacePath: string;
  fencingToken?: number;
  signal?: AbortSignal;
}

export interface ControlledWriteFileInput {
  toolCallId: string;
  relativePath: string;
  content: string;
  expectedBaselineSha256: string;
  /** Test hook: simulate crash right after file write before write_confirmed is persisted. */
  simulateCrashAfterWrite?: () => never;
}

/**
 * Closed tool gateway for Swarm members (§4.2, §4.6, §5.5).
 */
export function guardSwarmToolInvocation(
  ctx: ControlledToolContext,
  toolName: string,
): { allowed: true; canonicalWorkspace: string; fencingToken: number | null } {
  if (FORBIDDEN_SWARM_TOOLS.has(toolName)) {
    ctx.store.recordEvent(ctx.roomId, 'tool_forbidden', { memberId: ctx.memberId, toolName }, ctx.runId);
    throw new Error(`SWARM_TOOL_FORBIDDEN: ${toolName} is disabled inside Swarm-lite rooms`);
  }

  const canonical = normalizeWorkspaceId(ctx.workspacePath);
  const room = ctx.store.getRoom(ctx.roomId);
  if (!room || room.state !== 'active' || room.roomGeneration !== ctx.roomGeneration) {
    throw new Error(`SWARM_WRITE_BARRIER_REJECTED: room=${room?.state ?? 'missing'} gen=${room?.roomGeneration ?? -1}`);
  }
  if (ctx.signal?.aborted) {
    throw new Error('SWARM_RUN_ABORTED');
  }

  if (WRITE_OR_UNPROVEN_TOOLS.has(toolName)) {
    if (ctx.fencingToken === undefined) {
      throw new Error(`SWARM_LEASE_REQUIRED: tool=${toolName} requires active workspace write lease`);
    }
    const lease = findOverlappingLease(ctx.store, canonical);
    if (
      !lease ||
      lease.state !== 'held' ||
      lease.runId !== ctx.runId ||
      lease.roomId !== ctx.roomId ||
      lease.fencingToken !== ctx.fencingToken
    ) {
      throw new Error(`SWARM_LEASE_FENCING_REJECTED: tool=${toolName}`);
    }
    return { allowed: true, canonicalWorkspace: lease.workspaceId, fencingToken: lease.fencingToken };
  }

  return { allowed: true, canonicalWorkspace: canonical, fencingToken: null };
}

export function executeControlledFileWrite(
  ctx: ControlledToolContext,
  input: ControlledWriteFileInput,
): { intentId: string; newSha256: string } {
  const guard = guardSwarmToolInvocation(ctx, 'file_write');
  const root = normalizeWorkspaceId(ctx.workspacePath);
  const target = resolve(root, input.relativePath);
  const rel = relative(root, target);
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`SWARM_WRITE_OUT_OF_WORKSPACE: ${input.relativePath}`);
  }

  // Baseline hash check (lost-update protection, §4.6 / FI #10)
  const actualSha = sha256FileOrNonexistent(target);
  if (actualSha !== input.expectedBaselineSha256) {
    ctx.store.recordEvent(
      ctx.roomId,
      'write_baseline_conflict',
      { memberId: ctx.memberId, path: rel, expected: input.expectedBaselineSha256, actual: actualSha },
      ctx.runId,
    );
    throw new Error(`BASELINE_HASH_MISMATCH: ${rel} changed since read`);
  }

  // Persist write_intent BEFORE mutating disk (§3.3)
  const intentId = `wi_${randomUUID()}`;
  const now = Date.now();
  ctx.store.transaction(() => {
    // Re-check room generation and lease inside transaction
    const room = ctx.store.getRoom(ctx.roomId);
    if (!room || room.state !== 'active' || room.roomGeneration !== ctx.roomGeneration) {
      throw new Error('SWARM_WRITE_BARRIER_REJECTED');
    }
    ctx.store.db
      .prepare(
        `INSERT INTO swarm_write_intents(
          intent_id, run_id, tool_call_id, room_id, workspace_id, fencing_token,
          tool_name, target_path, status, created_at, updated_at
        ) VALUES(?, ?, ?, ?, ?, ?, 'file_write', ?, 'started', ?, ?)`,
      )
      .run(intentId, ctx.runId, input.toolCallId, ctx.roomId, guard.canonicalWorkspace, guard.fencingToken!, rel, now, now);
    ctx.store.db
      .prepare(`UPDATE workspace_write_lease SET write_intent_state = 'started' WHERE workspace_id = ? AND run_id = ? AND fencing_token = ?`)
      .run(guard.canonicalWorkspace, ctx.runId, guard.fencingToken!);
  });

  try {
    writeFileSync(target, input.content, 'utf8');
    if (input.simulateCrashAfterWrite) {
      input.simulateCrashAfterWrite();
    }
    const newSha = sha256FileOrNonexistent(target);
    ctx.store.transaction(() => {
      ctx.store.db
        .prepare(`UPDATE swarm_write_intents SET status = 'write_confirmed', updated_at = ? WHERE intent_id = ?`)
        .run(Date.now(), intentId);
      ctx.store.db
        .prepare(`UPDATE workspace_write_lease SET write_intent_state = 'write_confirmed' WHERE workspace_id = ? AND run_id = ? AND fencing_token = ?`)
        .run(guard.canonicalWorkspace, ctx.runId, guard.fencingToken!);
    });
    return { intentId, newSha256: newSha };
  } catch (error) {
    if (!(error instanceof Error && error.message === 'SIMULATED_PROCESS_CRASH')) {
      ctx.store.transaction(() => {
        ctx.store.db
          .prepare(`UPDATE swarm_write_intents SET status = 'write_failed', updated_at = ? WHERE intent_id = ?`)
          .run(Date.now(), intentId);
        ctx.store.db
          .prepare(`UPDATE workspace_write_lease SET write_intent_state = 'write_failed' WHERE workspace_id = ? AND run_id = ? AND fencing_token = ?`)
          .run(guard.canonicalWorkspace, ctx.runId, guard.fencingToken!);
      });
    }
    throw error;
  }
}
