import {execFileSync} from 'node:child_process';
import {readOnlyNetworkAllowed} from './read-only-shell.js';
import {readOnlyTerminalCommands} from './terminal-permissions.js';

export const computerUseTool='kteam_computer_use';
const appHint=(value:unknown)=>typeof value==='string'&&value.trim().length>0&&value.length<=256&&!/[\x00-\x1f\x7f]/.test(value);

export function computerInventoryQuery(input:Record<string,unknown>):boolean{
 const fields=Object.keys(input);
 if(input.action==='list_apps')return fields.length===1;
 return input.action==='list_windows'&&fields.every(field=>field==='action'||
  (field==='pid'&&typeof input.pid==='number'&&Number.isSafeInteger(input.pid)&&input.pid>0)||
  (field==='on_screen_only'&&typeof input.on_screen_only==='boolean')||
  (field==='app'&&appHint(input.app)));
}

export function computerWindowTarget(input:Record<string,unknown>){
 if(process.platform!=='darwin')return;
 const {action,pid,window_id,query,x,y,direction,pages,scope,capture_after,delivery_mode,button,count,by}=input;
 if(typeof pid!=='number'||!Number.isInteger(pid)||pid<1||pid>0x7fffffff||
    typeof window_id!=='string'||!/^[1-9][0-9]{0,9}$/.test(window_id)||Number(window_id)>0xffffffff)return;
 // Once both IDs are present, the application name is only a hint. It is
 // omitted from the dispatched pointer arguments and cannot select a fallback.
 if(Object.hasOwn(input,'app')&&!appHint(input.app))return;
 const fields=Object.keys(input).filter(field=>!['action','pid','window_id','app'].includes(field));
 const pixel=(value:unknown)=>typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=0x7fffffff;
 const point=pixel(x)&&pixel(y);
 const observation=(action==='capture'||action==='screenshot')&&
  fields.every(field=>field==='query'&&typeof query==='string');
 const pointerFields=(extra:string[])=>fields.every(field=>['x','y','scope','capture_after','delivery_mode',...extra].includes(field))&&
  (scope===undefined||scope==='window')&&(capture_after===undefined||typeof capture_after==='boolean')&&
  (delivery_mode===undefined||delivery_mode==='background');
 const click=action==='click'&&point&&(button===undefined||button==='left')&&
  (count===undefined||count===1)&&pointerFields(['button','count']);
 const scroll=action==='scroll'&&point&&
  typeof direction==='string'&&['up','down','left','right'].includes(direction)&&
  (pages===undefined||typeof pages==='number'&&Number.isInteger(pages)&&pages>0&&pages<=50)&&
  (by===undefined||by==='line'||by==='page')&&pointerFields(['direction','pages','by']);
 if(observation||click||scroll)return {pid,windowId:window_id,pointer:click||scroll};
}

/** Approval buttons and system permission panels cannot be operated by a task-wide grant. */
export function computerWindowApplication(pid:number){
 try{
  const args=['info','-only','name','-only','bundleID','-app',String(pid)];
  const info=execFileSync('/usr/bin/lsappinfo',args,{encoding:'utf8',timeout:2000,stdio:['ignore','pipe','ignore']});
  if(/bundleID="(?:com\.kteam\.desktop(?:\.[^"]+)?|com\.apple\.(?:systempreferences|SecurityAgent|UserNotificationCenter))"/i.test(info))return;
  return {name:/^"([^"\r\n]+)"\s+ASN:/m.exec(info)?.[1]};
 }catch{return;}
}

// The driver accepts a row index only with its exact snapshot and window.
const indexedActions=['click','double_click','right_click','middle_click','scroll','type','key','set_value'];
const indexedTargetFields=['snapshot_id','window_id'] as const;
const indexedTargetCondition={required:['action','element_index'],properties:{action:{enum:indexedActions}}};

export function invalidIndexedComputerTarget(input:Record<string,unknown>){
 return process.platform==='darwin'&&typeof input.action==='string'&&indexedActions.includes(input.action)&&
  Object.hasOwn(input,'element_index')&&indexedTargetFields.some(field=>!Object.hasOwn(input,field));
}

export function computerUseInputSchema(schema:Record<string,unknown>){
 if(process.platform!=='darwin')return schema;
 return {...schema,properties:{
  ...((schema.properties??{}) as Record<string,unknown>),
  snapshot_id:{type:'string',description:'Snapshot identity returned by capture of the same window. Required with element_index.'},
  element_token:{type:'string',description:'Element handle from the latest capture of this window. Use instead of element_index and snapshot_id.'},
 },allOf:[
  ...(Array.isArray(schema.allOf)?schema.allOf:[]),
  {if:indexedTargetCondition,then:{required:indexedTargetFields}},
 ]};
}

/** Eligibility for policy review. The current Host must still authorize the actual call. */
export function verifiableApprovalQuery(core:any,name:string,input:Record<string,unknown>,probeUrls:readonly string[]=[]){
 if(name===computerUseTool)return computerInventoryQuery(input);
 if(name!=='bash'||typeof input.command!=='string')return false;
 return !!readOnlyTerminalCommands(core,input.command)&&readOnlyNetworkAllowed(input.command,probeUrls);
}
