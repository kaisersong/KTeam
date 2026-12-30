/** Read-only projection over existing work, approval and inbox records. The board never owns task state. */
export interface StatusBoardRunFailure { source: 'teams' | 'bots'; code: string }
export interface StatusBoardRun { at: string; ok: boolean; failures: StatusBoardRunFailure[] }
interface StatusBoardItem {
  roomId: string;
  roomTitle?: string;
  botId?: string;
  memberName?: string;
  label: string;
  createdAt?: string;
  finishedAt?: string;
  activity?: string;
  /** A confirmed group handoff. The underlying conversation and action target stay unchanged. */
  sourceRoomId?: string;
  sourceRoomTitle?: string;
}
export interface StatusBoardWorkItem extends StatusBoardItem { jobId: string; state: string }
export interface StatusBoardBlockedItem extends StatusBoardItem { jobId: string; state: string; reason?: string }
export interface StatusBoardNeedsItem extends StatusBoardItem { kind: 'approval' | 'question' | 'proposal' | 'creation'; title?: string; expiresAt?: number }
export interface StatusBoardNumbers { inProgress: number; completed?: number; inactive?: number; blocked: number; needsYou: number; workingMembers: number; teams: number | null }
export interface StatusBoardSnapshot {
  ranAt: string;
  run: StatusBoardRun;
  blocks: { inProgress: StatusBoardWorkItem[]; completed?: StatusBoardWorkItem[]; inactive?: StatusBoardWorkItem[]; blocked: StatusBoardBlockedItem[]; needsYou: StatusBoardNeedsItem[] };
  numbers: StatusBoardNumbers;
  limited: boolean;
  /** Scoped lookup keys only. Authorized exchange details are read on demand. */
  origins?: { roomId: string; originIds: string[] }[];
}
