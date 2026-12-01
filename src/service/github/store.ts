import {existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {KTeamError} from '../../errors.js';
import type {MailSafeStorage} from '../mail/mail-account-store.js';
import {memberId, repository} from './contract.js';

const account = z.object({
  login: z.string().min(1), userId: z.number().int().positive(), revision: z.string().uuid(),
  token: z.string().min(1).optional(), expiresAt: z.number().optional(),
  memberId: memberId.optional(),
  repo: z.object({name: repository, id: z.number().int().positive()}).optional(),
});
const receipt = z.object({
  requestId: z.string().uuid(), hash: z.string().regex(/^[a-f0-9]{64}$/),
  status: z.enum(['pending', 'accepted', 'unknown', 'rejected']), reference: z.string().max(100).optional(),
});
const schema = z.object({version: z.literal(1), account: account.optional(), receipts: z.array(receipt).max(1000)});
export type GitHubAccount = z.infer<typeof account>;
export type GitHubState = z.infer<typeof schema>;

export class GitHubStore {
  private readonly file: string;

  constructor(root: string, private readonly crypto: MailSafeStorage) {
    this.file = resolve(existsSync(root) ? realpathSync(root) : root, 'github-connector', 'state.enc');
  }

  requireEncryption(): void {
    if (!this.crypto.isEncryptionAvailable() || this.crypto.getSelectedStorageBackend?.() === 'basic_text') {
      throw new KTeamError('github_secure_storage_unavailable');
    }
  }

  private checkPath(): void {
    for (let part = dirname(this.file); ; part = dirname(part)) {
      if (existsSync(part) && !lstatSync(part).isDirectory()) throw new KTeamError('github_store_unavailable');
      if (dirname(part) === part) break;
    }
    if (existsSync(this.file) && !lstatSync(this.file).isFile()) throw new KTeamError('github_store_unavailable');
  }

  load(): GitHubState {
    this.checkPath();
    if (!existsSync(this.file)) return {version: 1, receipts: []};
    this.requireEncryption();
    try {
      return schema.parse(JSON.parse(this.crypto.decryptString(readFileSync(this.file))));
    } catch {
      throw new KTeamError('github_store_unavailable');
    }
  }

  save(state: GitHubState): void {
    this.requireEncryption();
    this.checkPath();
    const dir = dirname(this.file);
    const staged = join(dir, randomUUID());
    try {
      mkdirSync(dir, {recursive: true, mode: 0o700});
      this.checkPath();
      writeFileSync(staged, this.crypto.encryptString(JSON.stringify(schema.parse(state))), {flag: 'wx', mode: 0o600});
      renameSync(staged, this.file);
    } catch {
      throw new KTeamError('github_store_unavailable');
    } finally {
      rmSync(staged, {force: true});
    }
  }
}
