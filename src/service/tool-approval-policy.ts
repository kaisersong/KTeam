import {readOnlyNetworkAllowed} from './read-only-shell.js';
import {readOnlyTerminalCommands} from './terminal-permissions.js';

export const computerUseTool='kteam_computer_use';

export function computerInventoryQuery(input:Record<string,unknown>):boolean{
 const fields=Object.keys(input);
 if(input.action==='list_apps')return fields.length===1;
 return input.action==='list_windows'&&fields.every(field=>field==='action'||
  (field==='pid'&&typeof input.pid==='number'&&Number.isSafeInteger(input.pid)&&input.pid>0)||
  (field==='on_screen_only'&&typeof input.on_screen_only==='boolean'));
}

/** Eligibility for policy review. The current Host must still authorize the actual call. */
export function verifiableApprovalQuery(core:any,name:string,input:Record<string,unknown>,probeUrls:readonly string[]=[]){
 if(name===computerUseTool)return computerInventoryQuery(input);
 if(name!=='bash'||typeof input.command!=='string')return false;
 return !!readOnlyTerminalCommands(core,input.command)&&readOnlyNetworkAllowed(input.command,probeUrls);
}
