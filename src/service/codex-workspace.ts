import {createHash} from 'node:crypto';
import {existsSync, lstatSync, mkdirSync, readFileSync, realpathSync} from 'node:fs';
import {join} from 'node:path';
import {KTeamError} from '../errors.js';
import {runLocal} from '../runtime/local-process.js';
import {codexDirectory, currentCodexWriteRoot, directoryContains, type CodexDispatch, type CodexWorkspacePlan} from './codex-write-grants.js';
import type {TeamStore} from './team-store.js';

const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const directoryId = /^msg_[a-f0-9]{32}$/;
const workspaceKey = (id: string) => 'codex-workspace:' + id;
const sameDirectory = (a: ReturnType<typeof codexDirectory>, b: ReturnType<typeof codexDirectory>) =>
 a.path === b.path && a.device === b.device && a.inode === b.inode;

interface WorkspaceReceipt {
 id: string;
 plan: CodexWorkspacePlan;
 status: 'preparing' | 'ready';
 directory?: ReturnType<typeof codexDirectory>;
 gitDirectory?: ReturnType<typeof codexDirectory>;
 configDigest?: string;
}

async function git(cwd: string, args: string[], signal?: AbortSignal) {
 const result=await runLocal('/usr/bin/git',['-c','protocol.allow=never','-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false',...args],{
  cwd,signal:signal??AbortSignal.timeout(45000),timeoutMs:45000,
  env:{PATH:'/usr/bin:/bin',LANG:'C',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_SYSTEM:'/dev/null',
   GIT_TERMINAL_PROMPT:'0',GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_NO_REPLACE_OBJECTS:'1'},
 });
 if(result.code!==0)throw new KTeamError('codex_workspace_git_failed',409);
 return result.stdout.trim();
}

export async function planCodexWorkspace(store: TeamStore, dispatch: CodexDispatch, id: string, sourcePath?: string) {
 if (process.platform !== 'darwin') throw new KTeamError('native_codex_write_sandbox_unavailable',409);
 if (!dispatch.allowWrite || !directoryId.test(id)) throw new KTeamError('invalid_input');
 const root = currentCodexWriteRoot(store, dispatch);
 const source = codexDirectory(sourcePath ?? root);
 if (!directoryContains(root, source.path)) throw new KTeamError('codex_write_target_outside',409);
 if (await git(source.path, ['rev-parse', '--show-toplevel']) !== source.path) {
  throw new KTeamError('codex_workspace_repo_required',409);
 }
 const base = await git(source.path, ['rev-parse', '--verify', 'HEAD^{commit}']);
 if (!objectId.test(base)) throw new KTeamError('codex_workspace_repo_required',409);
 return {id, source, base};
}

function workspacePath(store: TeamStore, plan: CodexWorkspacePlan) {
 if (!directoryId.test(plan.id)) throw new KTeamError('codex_workspace_changed',409);
 const base = join(realpathSync.native(store.root), 'codex-workspaces');
 return join(base, plan.id);
}

function activeSource(store: TeamStore, dispatch: CodexDispatch) {
 const granted = currentCodexWriteRoot(store, dispatch);
 const source = dispatch.workspace!.source;
 if (!directoryContains(granted, source.path) || !sameDirectory(source, codexDirectory(source.path))) {
  throw new KTeamError('codex_workspace_changed',409);
 }
}

/** Resolve a Host-owned writable checkout from the recorded plan, never a client-supplied path. */
export function codexWorkspaceDirectory(store: TeamStore, dispatch: CodexDispatch) {
 activeSource(store, dispatch);
 return recordedCodexWorkspaceDirectory(store, dispatch.workspace!);
}

export function recordedCodexWorkspaceDirectory(store: TeamStore, plan: CodexWorkspacePlan) {
 const receipt: WorkspaceReceipt = store.operation(workspaceKey(plan.id));
 const path = workspacePath(store, plan);
 if (receipt?.status !== 'ready' || !receipt.directory || receipt.directory.path !== path ||
     receipt.plan.base !== plan.base || !sameDirectory(receipt.plan.source, plan.source) ||
     !sameDirectory(receipt.directory, codexDirectory(path))) {
  throw new KTeamError('codex_workspace_changed',409);
 }
 return path;
}

const branchName = (plan: CodexWorkspacePlan) => 'kteam/task-' + plan.id.slice(4);

function gitMetadata(path: string) {
 const metadata=join(path,'.git'),directory=codexDirectory(metadata);
 if(directory.path!==metadata||['commondir','config.worktree','objects/info/alternates','objects/info/http-alternates'].some(name=>existsSync(join(metadata,name)))) {
  throw new KTeamError('codex_workspace_changed',409);
 }
 for(const name of ['HEAD','config','refs','objects']){
  const file=join(metadata,name);
  if(realpathSync.native(file)!==file)throw new KTeamError('codex_workspace_changed',409);
 }
 const config=join(metadata,'config'),stat=lstatSync(config);
 if(!stat.isFile()||stat.nlink!==1||stat.size>65536)throw new KTeamError('codex_workspace_changed',409);
 return {directory,digest:createHash('sha256').update(readFileSync(config)).digest('hex')};
}

export async function inspectCodexWorkspace(store: TeamStore, dispatch: CodexDispatch, signal?: AbortSignal) {
 const plan = dispatch.workspace!;
 const path = codexWorkspaceDirectory(store, dispatch);
 const receipt:WorkspaceReceipt=store.operation(workspaceKey(plan.id));
 // Git status can invoke a repository's configured filters. Only inspect the
 // private Git directory and config produced by the Host during allocation.
 const metadata=gitMetadata(path);
 if(!receipt.gitDirectory||!sameDirectory(metadata.directory,receipt.gitDirectory)||metadata.digest!==receipt.configDigest) {
  throw new KTeamError('codex_workspace_changed',409);
 }
 const branch = await git(path, ['symbolic-ref', '--short', 'HEAD'], signal);
 if (branch !== branchName(plan) || await git(path, ['rev-parse', '--show-toplevel'], signal) !== path) {
  throw new KTeamError('codex_workspace_changed',409);
 }
 const head = await git(path, ['rev-parse', '--verify', 'HEAD^{commit}'], signal);
 const dirty = !!(await git(path, ['status','--porcelain=v1','--untracked-files=normal','--ignore-submodules=all'], signal));
 return {path, branch, head, dirty, taskId: plan.id, previousJobId: plan.previousJobId};
}

export async function prepareCodexWorkspace(store: TeamStore, dispatch: CodexDispatch, signal: AbortSignal, guard: () => Promise<void>) {
 const plan = dispatch.workspace!;
 activeSource(store, dispatch);
 const id = workspaceKey(plan.id), previous: WorkspaceReceipt | undefined = store.operation(id);
 if (previous?.status === 'ready') {
  const snapshot=await inspectCodexWorkspace(store,dispatch,signal);
  if(plan.expectedHead&&plan.expectedHead!==snapshot.head)throw new KTeamError('codex_workspace_changed',409);
  if(snapshot.dirty)throw new KTeamError('codex_workspace_dirty',409);
  return snapshot;
 }
 const path = workspacePath(store, plan), base = join(path, '..');
 if (plan.previousJobId || previous || existsSync(path)) throw new KTeamError('codex_workspace_result_unknown',409);
 mkdirSync(base,{recursive:true,mode:0o700});
 if (lstatSync(base).isSymbolicLink() || realpathSync.native(base) !== base) throw new KTeamError('codex_workspace_changed',409);
 await guard();
 signal.throwIfAborted();
 activeSource(store, dispatch);
 const intent = store.saveOperation({id,plan,status:'preparing'},0);
 // A local clone provides an independent Git directory. The executor's write scope
 // can include its commits and refs without granting writes to the source repository.
 await git(base, ['-c','protocol.file.allow=always','clone','--no-local','--no-checkout','--no-tags','--',plan.source.path,path],signal);
 await git(path, ['switch','--no-track','-c',branchName(plan),plan.base],signal);
 await git(path, ['remote','remove','origin'],signal);
 await guard();
 signal.throwIfAborted();
 activeSource(store, dispatch);
 const directory = codexDirectory(path);
 if (directory.path !== path) throw new KTeamError('codex_workspace_changed',409);
 const metadata=gitMetadata(path);
 store.saveOperation({...intent,status:'ready',directory,gitDirectory:metadata.directory,configDigest:metadata.digest},intent.revision);
 return inspectCodexWorkspace(store, dispatch, signal);
}

/** Codex's sandbox protects .git. The Host checkpoints changes only in the
 * dedicated checkout, with the current task admission and no remote. */
export async function checkpointCodexWorkspace(store: TeamStore, dispatch: CodexDispatch, signal: AbortSignal, guard: () => Promise<void>) {
 const snapshot=await inspectCodexWorkspace(store,dispatch,signal);
 if(!snapshot.dirty)return snapshot;
 await guard();
 await git(snapshot.path,['add','--all','--','.'],signal);
 await guard();
 await git(snapshot.path,['-c','user.name=KTeam','-c','user.email=kteam@local.invalid','-c','commit.gpgsign=false',
  'commit','--no-verify','-m','Checkpoint KTeam workspace task'],signal);
 await guard();
 return inspectCodexWorkspace(store,dispatch,signal);
}
