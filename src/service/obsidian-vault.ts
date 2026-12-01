import {randomUUID} from 'node:crypto';
import {
  closeSync, constants, fstatSync, linkSync, lstatSync, openSync, opendirSync,
  readSync, realpathSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import {dirname, isAbsolute, join, relative, sep} from 'node:path';
import {z} from 'zod';

export const noteLimit = 128 * 1024;
export const notePath = z.string().min(4).max(1024).refine(path =>
  /\.md$/i.test(path) && path.split('/').every(part =>
    part.length > 0 && !part.startsWith('.') && !/[\x00-\x1f\x7f<>:"\\|?*]|[. ]$/.test(part) &&
    !/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)));

export const memberScope = z.object({
  botId: z.string().min(1).max(256), roomId: z.string().min(1).max(256), path: notePath,
}).strict();
export const vaultGrant = z.object({
  root: z.string().refine(isAbsolute), device: z.string(), inode: z.string(),
  revision: z.string().uuid(), member: memberScope.optional(),
}).strict();
export type VaultGrant = z.infer<typeof vaultGrant>;
export type VaultView = {ok: true; root: string | null; revision: string | null; member?: VaultGrant['member']};
export type VaultReview = {target: string; text: string; overwrite: boolean};

const metadata = (path: string) => lstatSync(path, {bigint: true, throwIfNoEntry: false});
const identity = (info: NonNullable<ReturnType<typeof metadata>>) => `${info.dev}:${info.ino}`;
const version = (info: NonNullable<ReturnType<typeof metadata>>) =>
  `${identity(info)}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;

export class ObsidianVault {
  private operation?: AbortController;

  constructor(private readonly deps: {
    load: () => VaultGrant | undefined;
    save: (grant: VaultGrant | undefined) => void;
    choose: () => Promise<string | undefined>;
    approve: (review: VaultReview, signal: AbortSignal) => Promise<boolean>;
  }) {}

  view(): VaultView {
    const grant = this.deps.load();
    return {ok: true, root: grant?.root ?? null, revision: grant?.revision ?? null, member: grant?.member};
  }

  cancel() {
    this.operation?.abort();
  }

  private root(grant: VaultGrant) {
    const info = metadata(grant.root);
    if (!info?.isDirectory() || realpathSync.native(grant.root) !== grant.root ||
        info.dev.toString() !== grant.device || info.ino.toString() !== grant.inode) {
      throw Error('obsidian_vault_changed');
    }
    return info;
  }

  private target(grant: VaultGrant, path: string) {
    const parsed = notePath.safeParse(path);
    if (!parsed.success) throw Error('obsidian_invalid_path');
    const folders = [identity(this.root(grant))];
    let target = grant.root;
    let info: ReturnType<typeof metadata>;
    const parts = parsed.data.split('/');
    for (const [index, part] of parts.entries()) {
      target = join(target, part);
      const last = index === parts.length - 1;
      info = metadata(target);
      if (!info && last) return {target, folders: folders.join('/'), info: undefined};
      if (!info || (last ? !info.isFile() || info.nlink !== 1n : !info.isDirectory())) {
        throw Error('obsidian_invalid_path');
      }
      const resolved = realpathSync.native(target);
      const within = relative(grant.root, resolved);
      if (!within || within === '..' || within.startsWith('..' + sep) || isAbsolute(within)) {
        throw Error('obsidian_invalid_path');
      }
      if (!last) folders.push(identity(info));
    }
    return {target, folders: folders.join('/'), info};
  }

  private read(grant: VaultGrant, path: string) {
    const initial = this.target(grant, path);
    if (!initial.info) throw Error('obsidian_note_missing');
    const fd = openSync(initial.target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const opened = fstatSync(fd, {bigint: true});
      const current = this.target(grant, path);
      if (!opened.isFile() || opened.nlink !== 1n || !current.info ||
          version(opened) !== version(initial.info) || version(opened) !== version(current.info) ||
          initial.folders !== current.folders) throw Error('obsidian_note_changed');
      if (opened.size > BigInt(noteLimit)) throw Error('obsidian_note_limit');
      const bytes = Buffer.alloc(Number(opened.size));
      let offset = 0;
      while (offset < bytes.length) {
        const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
        if (!count) throw Error('obsidian_note_changed');
        offset += count;
      }
      if (version(opened) !== version(fstatSync(fd, {bigint: true}))) throw Error('obsidian_note_changed');
      return {text: new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes), version: version(opened)};
    } finally {
      closeSync(fd);
    }
  }

  memberGrant() {
    const grant = this.deps.load();
    return grant?.member && {revision: grant.revision, ...grant.member};
  }

  readForMember(scope: NonNullable<ReturnType<ObsidianVault['memberGrant']>>) {
    const grant = this.deps.load();
    if (!grant?.member || grant.revision !== scope.revision || grant.member.botId !== scope.botId ||
        grant.member.roomId !== scope.roomId || grant.member.path !== scope.path) throw Error('obsidian_denied');
    return this.read(grant, scope.path).text;
  }

  private list(grant: VaultGrant) {
    const notes: string[] = [];
    const folders = [''];
    let scanned = 0;
    while (folders.length) {
      const folder = folders.pop()!;
      const path = join(grant.root, folder);
      this.root(grant);
      if (!metadata(path)?.isDirectory() || relative(grant.root, realpathSync.native(path)) !== folder.split('/').join(sep)) continue;
      const dir = opendirSync(path);
      try {
        for (let row = dir.readSync(); row; row = dir.readSync()) {
          if (++scanned > 20000 || notes.length >= 5000) return {ok: true, notes: notes.sort(), truncated: true};
          const name = folder ? folder + '/' + row.name : row.name;
          if (!notePath.safeParse(row.isDirectory() ? name + '/x.md' : name).success) continue;
          if (row.isDirectory()) folders.push(name);
          if (row.isFile() && metadata(join(path, row.name))?.nlink === 1n) notes.push(name);
        }
      } finally {
        dir.closeSync();
      }
    }
    return {ok: true, notes: notes.sort(), truncated: false};
  }

  private async interactive<T>(run: (signal: AbortSignal) => Promise<T>) {
    if (this.operation && !this.operation.signal.aborted) throw Error('obsidian_busy');
    const operation = new AbortController();
    this.operation = operation;
    try {
      return await run(operation.signal);
    } finally {
      if (this.operation === operation) this.operation = undefined;
    }
  }

  async control(raw: unknown, source: string) {
    if (source !== 'user') throw Error('obsidian_denied');
    const result = controlSchema.safeParse(raw);
    if (!result.success) throw Error('obsidian_invalid_input');
    const input = result.data;
    const grant = this.deps.load();
    if (input.revision !== (grant?.revision ?? null)) throw Error('obsidian_vault_changed');
    if (input.action === 'disconnect') {
      this.cancel();
      this.deps.save(undefined);
      return this.view();
    }
    if (input.action === 'connect') return this.interactive(async signal => {
      const selected = await this.deps.choose();
      if (!selected || signal.aborted) return this.view();
      const root = realpathSync.native(selected);
      const info = metadata(root);
      if (!info?.isDirectory()) throw Error('obsidian_invalid_path');
      this.deps.save({root, device: info.dev.toString(), inode: info.ino.toString(), revision: randomUUID()});
      return this.view();
    });
    if (!grant) throw Error('obsidian_denied');
    if (input.action === 'list') return this.list(grant);
    if (input.action === 'read') return {ok: true, ...this.read(grant, input.path)};
    if (input.action === 'member') {
      if (input.member) this.read(grant, input.member.path);
      this.deps.save({...grant, revision: randomUUID(), member: input.member ?? undefined});
      this.cancel();
      return this.view();
    }
    return this.interactive(async signal => {
      const before = this.target(grant, input.path);
      if ((before.info ? version(before.info) : null) !== input.expectedVersion) throw Error('obsidian_note_changed');
      if (!await this.deps.approve({target: before.target, text: input.text, overwrite: Boolean(before.info)}, signal) ||
          signal.aborted || this.deps.load()?.revision !== grant.revision) {
        return {ok: true, written: false};
      }
      const check = () => {
        const now = this.target(grant, input.path);
        if (now.folders !== before.folders ||
            (now.info && version(now.info)) !== (before.info && version(before.info))) {
          throw Error('obsidian_note_changed');
        }
      };
      check();
      const staged = join(dirname(before.target), `.kteam-${randomUUID()}.tmp`);
      const fd = openSync(staged, 'wx', before.info ? Number(before.info.mode & 0o777n) : 0o600);
      const stagedIdentity = identity(fstatSync(fd, {bigint: true}));
      try {
        try {
          check();
          if (!ownsStaged()) throw Error('obsidian_note_changed');
          writeFileSync(fd, input.text, 'utf8');
        } finally {closeSync(fd);}
        check();
        if (!ownsStaged()) throw Error('obsidian_note_changed');
        try {
          if (before.info) renameSync(staged, before.target);
          else linkSync(staged, before.target);
        } catch {
          throw Error('obsidian_write_unknown');
        }
        return {ok: true, written: true};
      } finally {
        try {if (ownsStaged()) rmSync(staged);} catch { /* Never retry a write after commit. */ }
      }

      function ownsStaged() {
        const info = metadata(staged);
        return info?.isFile() && identity(info) === stagedIdentity;
      }
    });
  }
}

const revision = z.string().uuid().nullable();
const controlSchema = z.discriminatedUnion('action', [
  z.object({action: z.literal('connect'), revision}).strict(),
  z.object({action: z.literal('disconnect'), revision}).strict(),
  z.object({action: z.literal('list'), revision}).strict(),
  z.object({action: z.literal('read'), revision, path: notePath}).strict(),
  z.object({action: z.literal('member'), revision, member: memberScope.nullable()}).strict(),
  z.object({action: z.literal('write'), revision, path: notePath, expectedVersion: z.string().max(256).nullable(),
    text: z.string().max(noteLimit).refine(text => !text.includes('\0') &&
      Buffer.byteLength(text) <= noteLimit && Buffer.from(text).toString() === text),
  }).strict(),
]);
export type VaultControl = z.infer<typeof controlSchema>;
