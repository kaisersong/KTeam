import {existsSync,mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {join,resolve} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import type {AttentionFact} from './attention-level.js';

export interface AttentionInboxItem {
 id:string;
 key:string;
 fact:AttentionFact;
 title:string;
 body:string;
 at:number;
 expiresAt:number;
 version:string;
}

const fileName='attention-inbox.json';
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function attentionHostRoot(root?:string){
 return resolve(root||process.env.KTEAM_DATA_DIR||join(homedir(),'.kteam'));
}

function inboxPath(root:string){return join(attentionHostRoot(root),fileName);}

function readInbox(root:string):AttentionInboxItem[]{
 const path=inboxPath(root);
 if(!existsSync(path))return [];
 try{
  const parsed=JSON.parse(readFileSync(path,'utf8')) as {items?:AttentionInboxItem[]};
  return Array.isArray(parsed.items)?parsed.items.filter(item=>item&&typeof item.key==='string'&&typeof item.id==='string'):[];
 }catch{return [];}
}

function writeInbox(root:string,items:AttentionInboxItem[]){
 const dir=attentionHostRoot(root);
 mkdirSync(dir,{recursive:true,mode:0o700});
 const path=inboxPath(dir),temporary=path+'.'+randomUUID()+'.tmp';
 writeFileSync(temporary,JSON.stringify({items:items.slice(-200)}),{mode:0o600});
 renameSync(temporary,path);
}

/** Durable hand-off from conversation-activity exits into the desktop notification gate. */
export function enqueueAttentionInbox(item:Omit<AttentionInboxItem,'id'|'version'|'expiresAt'> & {expiresAt?:number;version?:string},root?:string){
 const host=attentionHostRoot(root),now=item.at,current=readInbox(host).filter(row=>row.expiresAt>now-86400000);
 if(current.some(row=>row.key===item.key))return current.find(row=>row.key===item.key)!;
 const next:AttentionInboxItem={
  id:item.key,
  key:item.key,
  fact:item.fact,
  title:item.title.slice(0,120),
  body:item.body.slice(0,180),
  at:item.at,
  expiresAt:item.expiresAt??item.at+86400000,
  version:item.version??hash([item.key,item.at,item.fact]),
 };
 writeInbox(host,[...current,next]);
 return next;
}

export function listAttentionInbox(now:number,root?:string){
 return readInbox(attentionHostRoot(root)).filter(item=>item.expiresAt>now);
}
