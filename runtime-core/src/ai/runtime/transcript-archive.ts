import {
  appendFileSync,
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

type TranscriptSourceMessage = {
  role: 'user' | 'assistant';
  content: Array<{
    type: string;
    text?: string;
    content?: unknown;
    tool_use_id?: string;
  }>;
};

export const TRANSCRIPT_ARCHIVE_FILE_MODE = 0o600;
export const TRANSCRIPT_ARCHIVE_DIR_MODE = 0o700;
export const DEFAULT_TRANSCRIPT_SEARCH_LIMIT = 10;
export const MAX_TRANSCRIPT_SEARCH_LIMIT = 10;
export const DEFAULT_TRANSCRIPT_READ_RECORDS = 50;
export const MAX_TRANSCRIPT_READ_RECORDS = 200;

const SESSION_ID_PATTERN = /^[A-Za-z0-9._:-]{1,160}$/;
const COMPACTION_ID_PATTERN = /^[A-Za-z0-9._:-]{1,160}$/;

export type TranscriptRecordKind = 'text' | 'tool_result';

export interface TranscriptArchiveRecord {
  sessionId: string;
  compactionId: string;
  index: number;
  role: 'user' | 'assistant' | 'tool_result';
  kind: TranscriptRecordKind;
  text: string;
  toolCallId?: string;
}

export interface TranscriptSearchHit {
  compactionId: string;
  index: number;
  role: TranscriptArchiveRecord['role'];
  kind: TranscriptRecordKind;
  offset: number;
  snippet: string;
  toolCallId?: string;
}

export interface TranscriptSearchResult {
  hits: TranscriptSearchHit[];
  truncated: boolean;
}

export interface TranscriptReadResult {
  records: TranscriptArchiveRecord[];
  text: string;
  nextOffset: number | null;
}

const archives = new Map<string, TranscriptArchive>();

export function defaultSessionTranscriptDir(): string {
  const base = process.env.KTEAM_MODEL_CONFIG_DIR
    ?? join(process.env.KTEAM_DATA_DIR ?? join(homedir(), '.kteam'), 'runtime');
  return join(base, 'sessions');
}

export function bindSessionTranscriptArchive(sessionId: string, sessionDir: string): TranscriptArchive {
  const archive = new TranscriptArchive(sessionDir);
  archives.set(assertSessionId(sessionId), archive);
  return archive;
}

export function unbindSessionTranscriptArchive(sessionId: string): void {
  archives.delete(sessionId);
}

export function getBoundTranscriptArchive(sessionId: string): TranscriptArchive {
  const bound = archives.get(sessionId);
  if (bound) return bound;
  return bindSessionTranscriptArchive(sessionId, defaultSessionTranscriptDir());
}

export function transcriptArchivePath(sessionDir: string, sessionId: string): string {
  return join(sessionDir, 'transcripts', `${assertSessionId(sessionId)}.compacted.jsonl`);
}

export class TranscriptArchive {
  constructor(readonly sessionDir: string) {}

  appendSegment(input: {
    sessionId: string;
    compactionId: string;
    messages: readonly TranscriptSourceMessage[];
  }): TranscriptArchiveRecord[] {
    const sessionId = assertSessionId(input.sessionId);
    const compactionId = assertCompactionId(input.compactionId);
    const records = visibleTranscriptRecords(sessionId, compactionId, input.messages);
    const file = this.ensureArchiveFile(sessionId);
    if (records.length === 0) return records;
    const payload = records.map(record => JSON.stringify(record)).join('\n') + '\n';
    appendFileSync(file, payload, { encoding: 'utf8', mode: TRANSCRIPT_ARCHIVE_FILE_MODE });
    chmodIfPossible(file, TRANSCRIPT_ARCHIVE_FILE_MODE);
    return records;
  }

  search(input: {
    sessionId: string;
    compactionId: string;
    query: string;
    limit?: number;
  }): TranscriptSearchResult {
    const limit = clampSearchLimit(input.limit);
    const query = typeof input.query === 'string' ? input.query : '';
    if (!query.trim()) return { hits: [], truncated: false };
    const records = this.loadRecords(input.sessionId, input.compactionId);
    const hits: TranscriptSearchHit[] = [];
    const needle = query.toLowerCase();
    for (const record of records) {
      const haystack = record.text.toLowerCase();
      let from = 0;
      while (from <= haystack.length) {
        const offset = haystack.indexOf(needle, from);
        if (offset === -1) break;
        hits.push({
          compactionId: record.compactionId,
          index: record.index,
          role: record.role,
          kind: record.kind,
          offset,
          snippet: snippetAround(record.text, offset, query.length),
          ...(record.toolCallId ? { toolCallId: record.toolCallId } : {}),
        });
        if (hits.length >= limit) {
          const more = haystack.indexOf(needle, offset + Math.max(needle.length, 1)) !== -1
            || records.some(other => other.index > record.index && other.text.toLowerCase().includes(needle));
          return { hits, truncated: more };
        }
        from = offset + Math.max(needle.length, 1);
      }
    }
    return { hits, truncated: false };
  }

  readRange(input: {
    sessionId: string;
    compactionId: string;
    offset?: number;
    limit?: number;
  }): TranscriptReadResult {
    const records = this.loadRecords(input.sessionId, input.compactionId);
    const offset = clampOffset(input.offset);
    const limit = clampReadLimit(input.limit);
    const slice = records.slice(offset, offset + limit);
    const nextOffset = offset + slice.length < records.length ? offset + slice.length : null;
    return {
      records: slice,
      text: slice.map(formatRecord).join('\n'),
      nextOffset,
    };
  }

  private loadRecords(sessionId: string, compactionId: string): TranscriptArchiveRecord[] {
    let safeSession: string;
    let safeCompaction: string;
    try {
      safeSession = assertSessionId(sessionId);
      safeCompaction = assertCompactionId(compactionId);
    } catch {
      return [];
    }
    const file = transcriptArchivePath(this.sessionDir, safeSession);
    if (!existsSync(file)) return [];
    let raw: string;
    try {
      const stat = lstatSync(file);
      if (stat.isSymbolicLink() || !stat.isFile()) return [];
      raw = readFileSync(file, 'utf8');
    } catch {
      return [];
    }
    if (!raw.trim()) return [];
    const records: TranscriptArchiveRecord[] = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      const parsed = parseRecord(line, safeSession, safeCompaction);
      if (parsed) records.push(parsed);
    }
    return records;
  }

  private ensureArchiveFile(sessionId: string): string {
    ensurePrivateDir(this.sessionDir);
    const transcripts = join(this.sessionDir, 'transcripts');
    ensurePrivateDir(transcripts);
    const file = transcriptArchivePath(this.sessionDir, sessionId);
    if (existsSync(file)) {
      const stat = lstatSync(file);
      if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('transcript_archive_path_invalid');
      chmodIfPossible(file, TRANSCRIPT_ARCHIVE_FILE_MODE);
      return file;
    }
    const fd = openSync(file, 'wx', TRANSCRIPT_ARCHIVE_FILE_MODE);
    closeSync(fd);
    chmodIfPossible(file, TRANSCRIPT_ARCHIVE_FILE_MODE);
    return file;
  }
}

export function visibleTranscriptRecords(
  sessionId: string,
  compactionId: string,
  messages: readonly TranscriptSourceMessage[],
): TranscriptArchiveRecord[] {
  const records: TranscriptArchiveRecord[] = [];
  for (const message of messages) {
    if (!message || (message.role !== 'user' && message.role !== 'assistant') || !Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (!block || typeof block !== 'object') continue;
      if (block.type === 'text' && typeof block.text === 'string' && block.text) {
        records.push({
          sessionId, compactionId, index: records.length, role: message.role, kind: 'text', text: block.text,
        });
        continue;
      }
      if (block.type === 'tool_result' && typeof block.content === 'string') {
        records.push({
          sessionId,
          compactionId,
          index: records.length,
          role: 'tool_result',
          kind: 'tool_result',
          text: block.content,
          ...(typeof block.tool_use_id === 'string' && block.tool_use_id ? { toolCallId: block.tool_use_id } : {}),
        });
      }
    }
  }
  return records;
}

function parseRecord(line: string, sessionId: string, compactionId: string): TranscriptArchiveRecord | undefined {
  try {
    const value = JSON.parse(line) as Partial<TranscriptArchiveRecord>;
    if (value?.sessionId !== sessionId || value.compactionId !== compactionId) return;
    if (value.kind !== 'text' && value.kind !== 'tool_result') return;
    if (typeof value.text !== 'string' || typeof value.index !== 'number' || !Number.isSafeInteger(value.index) || value.index < 0) return;
    if (value.role !== 'user' && value.role !== 'assistant' && value.role !== 'tool_result') return;
    return {
      sessionId,
      compactionId,
      index: value.index,
      role: value.role,
      kind: value.kind,
      text: value.text,
      ...(typeof value.toolCallId === 'string' && value.toolCallId ? { toolCallId: value.toolCallId } : {}),
    };
  } catch {
    return;
  }
}

function formatRecord(record: TranscriptArchiveRecord): string {
  const label = record.kind === 'tool_result'
    ? `tool_result${record.toolCallId ? ':' + record.toolCallId : ''}`
    : record.role;
  return `[${record.index}] ${label}: ${record.text}`;
}

function snippetAround(text: string, offset: number, length: number): string {
  const start = Math.max(0, offset - 40);
  const end = Math.min(text.length, offset + length + 40);
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}

function clampSearchLimit(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_TRANSCRIPT_SEARCH_LIMIT;
  if (!Number.isFinite(limit) || !Number.isInteger(limit) || limit <= 0) return DEFAULT_TRANSCRIPT_SEARCH_LIMIT;
  return Math.min(limit, MAX_TRANSCRIPT_SEARCH_LIMIT);
}

function clampReadLimit(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_TRANSCRIPT_READ_RECORDS;
  if (!Number.isFinite(limit) || !Number.isInteger(limit) || limit <= 0) return DEFAULT_TRANSCRIPT_READ_RECORDS;
  return Math.min(limit, MAX_TRANSCRIPT_READ_RECORDS);
}

function clampOffset(offset: number | undefined): number {
  if (offset === undefined) return 0;
  if (!Number.isFinite(offset) || !Number.isInteger(offset) || offset < 0) return 0;
  return offset;
}

function assertSessionId(sessionId: string): string {
  if (typeof sessionId !== 'string' || !SESSION_ID_PATTERN.test(sessionId) || sessionId.includes('..')) {
    throw new Error('transcript_session_id_invalid');
  }
  return sessionId;
}

function assertCompactionId(compactionId: string): string {
  if (typeof compactionId !== 'string' || !COMPACTION_ID_PATTERN.test(compactionId) || compactionId.includes('..')) {
    throw new Error('transcript_compaction_id_invalid');
  }
  return compactionId;
}

function ensurePrivateDir(path: string): void {
  if (existsSync(path)) {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('transcript_archive_dir_invalid');
    chmodIfPossible(path, TRANSCRIPT_ARCHIVE_DIR_MODE);
    return;
  }
  mkdirSync(path, { recursive: true, mode: TRANSCRIPT_ARCHIVE_DIR_MODE });
  chmodIfPossible(path, TRANSCRIPT_ARCHIVE_DIR_MODE);
}

function chmodIfPossible(path: string, mode: number): void {
  if (process.platform === 'win32') return;
  try { chmodSync(path, mode); } catch { /* Best-effort on filesystems that ignore POSIX modes. */ }
}
