import {z} from 'zod';

const revision = z.string().uuid();
const repoPart = z.string().regex(/^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,99}$/);
export const repository = z.string().refine(value => {
  const parts = value.split('/');
  return parts.length === 2 && parts.every(part => repoPart.safeParse(part).success);
});
export const memberId = z.string().min(1).max(128).regex(/^[A-Za-z0-9_.:-]+$/);
const path = z.string().max(1024).refine(value => value.split('/').every(
  part => part && part !== '.' && part !== '..' && !/[\\\x00-\x1f\x7f]/.test(part),
));
const number = z.number().int().positive().safe();
const ref = z.string().min(1).max(255).regex(/^[^\s\x00-\x1f\x7f]+$/);
const title = z.string().trim().min(1).max(256).regex(/^[^\r\n]+$/);
const body = z.string().max(16000).refine(value => !value.includes('\0'));
const write = {revision, requestId: z.string().uuid()};
export const memberQuery = z.discriminatedUnion('kind', [
  z.object({kind: z.literal('default-branch-checks'), repository}).strict(),
  z.object({kind: z.enum(['issues', 'pulls']), repository, number: number.optional()}).strict(),
  z.object({kind: z.literal('contents'), repository, path: z.union([path, z.literal('')]), ref: ref.optional()}).strict(),
]);
export type GitHubMemberQuery = z.infer<typeof memberQuery>;

export const githubCommand = z.discriminatedUnion('action', [
  z.object({action: z.literal('connect')}).strict(),
  z.object({action: z.literal('cancel'), operationId: revision}).strict(),
  z.object({action: z.literal('disconnect')}).strict(),
  z.object({action: z.literal('grantMember'), revision, memberId: memberId.nullable()}).strict(),
  z.object({action: z.literal('select'), revision, repository}).strict(),
  z.object({action: z.literal('read'), revision, kind: z.enum(['issues', 'pulls']), number: number.optional()}).strict(),
  z.object({action: z.literal('contents'), revision, path: z.union([path, z.literal('')]), ref: ref.optional()}).strict(),
  z.object({action: z.literal('comment'), ...write, kind: z.enum(['issues', 'pulls']), number, body: body.refine(value => value.trim().length > 0)}).strict(),
  z.object({action: z.literal('replaceFile'), ...write, path, branch: ref, sha: z.string().regex(/^[0-9a-f]{40}$/), message: title, content: body}).strict(),
  z.object({action: z.literal('createPull'), ...write, head: ref, base: ref, title, body}).strict(),
]);
export type GitHubCommand = z.infer<typeof githubCommand>;
export type GitHubWrite = Extract<GitHubCommand, {requestId: string}>;
export interface GitHubView {
  configured: boolean;
  account?: {login: string; revision: string; repository?: string; memberId?: string; needsReconnect: boolean};
  flow: {phase: 'idle' | 'waiting' | 'failed' | 'timed_out' | 'cancelled'; operationId?: string; userCode?: string; error?: string};
}
export interface GitHubReadResult {
  text: string;
  file?: {path: string; ref: string; sha: string; content: string};
}

export interface GitHubWriteReceipt {
  status: 'accepted' | 'cancelled';
  reference?: string;
}
