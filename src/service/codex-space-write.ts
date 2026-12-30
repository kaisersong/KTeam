import {realpathSync, statSync} from 'node:fs';
import {basename, isAbsolute, join, parse, relative, sep} from 'node:path';
import {KTeamError} from '../errors.js';
import {assignedManagedWorkspace,spaceSettings} from './kteam-space.js';
import type {TeamStore} from './team-store.js';

function codexDirectory(path: string) {
 if (!isAbsolute(path)||/[\u0000-\u001f]/.test(path)) throw new KTeamError('codex_write_directory_invalid', 409);
 try {
  const canonical = realpathSync.native(path), stat = statSync(canonical, {bigint:true});
  if (!stat.isDirectory() || canonical === parse(canonical).root || /[\u0000-\u001f]/.test(canonical)) throw Error('invalid directory');
  return {path:canonical,device:String(stat.dev),inode:String(stat.ino)};
 } catch { throw new KTeamError('codex_write_directory_invalid', 409); }
}

export function directoryContains(root: string, path: string) {
 const fromRoot = relative(root,path);
 return fromRoot === '' || (!isAbsolute(fromRoot) && fromRoot !== '..' && !fromRoot.startsWith('..'+sep));
}


/** Resolve an existing private assignment. A path inside the Space alone grants nothing. */
export function directCodexSpace(store:TeamStore,botId:string,roomId:string,cwd:string){
 if(process.platform!=='darwin')return;
 const team=store.settings(roomId),binding=store.binding(botId);
 if(team?.kind!=='direct'||team.delivery==='external-agent'||team.paused||store.state('deleted-conversation:'+roomId)||
    binding?.kind!=='local-native'||binding.modelId!=='local-agent:codex')return;
 const room=store.state<{kind:string;members:{botId:string}[]}>('conversation:'+roomId);
 if(room?.kind!=='direct'||room.members?.length!==1||room.members[0]?.botId!==botId)return;
 const space=spaceSettings(store);
 if(!space.available||join(space.path,'bots',basename(cwd))!==cwd||
    assignedManagedWorkspace(store,botId,roomId)!==cwd)return;
 const directory=codexDirectory(cwd);
 if(directory.path!==cwd)throw new KTeamError('native_workspace_changed',409);
 return {...directory,revision:space.revision};
}

export function assertDirectCodexSpace(store:TeamStore,botId:string,roomId:string,initial:NonNullable<ReturnType<typeof directCodexSpace>>){
 const actual=directCodexSpace(store,botId,roomId,initial.path);
 if(!actual||actual.revision!==initial.revision||actual.device!==initial.device||actual.inode!==initial.inode)
  throw new KTeamError('native_workspace_changed',409);
}
