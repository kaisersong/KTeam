import type {DatabaseSync} from 'node:sqlite';
import {fields,KTeamError,record} from '../errors.js';
import type {MailFile,FileReceipt,CardSummary} from '../protocol/aimp-mail-files.js';
import type {AimpLetter} from '../protocol/aimp-network.js';
import {hash,hex64} from '../vendor/aimp-attachments/contract.js';
import {fileError,metadata,type Content} from './aimp-mail-wire.js';

export type MailContent=Content|(MailFile&{transfer:string});
export type VerifiedMail={scope:string;peer:string;thread:string;event:string;nonce:string;digest:string;files:MailContent[];card?:CardSummary};

// Keep only file material and transfer identities. Conversation text and read state stay in PeerInbox.
export class MailStore{
 constructor(private db:DatabaseSync){
  db.exec(`CREATE TABLE IF NOT EXISTS mail_uploads(
   scope TEXT NOT NULL, id TEXT NOT NULL, confirmed INTEGER NOT NULL, receipts TEXT NOT NULL,
   PRIMARY KEY(scope,id));
   CREATE TABLE IF NOT EXISTS mail_files(
    scope TEXT NOT NULL, mail TEXT NOT NULL, peer TEXT NOT NULL, thread TEXT NOT NULL, event TEXT NOT NULL,
    nonce TEXT NOT NULL, digest TEXT NOT NULL, metadata TEXT NOT NULL, card TEXT, saved INTEGER NOT NULL,
    PRIMARY KEY(scope,mail), UNIQUE(scope,peer,event), UNIQUE(scope,peer,nonce));
   CREATE TABLE IF NOT EXISTS mail_content(
    scope TEXT NOT NULL, mail TEXT NOT NULL, sha TEXT NOT NULL, data BLOB, transfer TEXT,
    CHECK((data IS NULL) <> (transfer IS NULL)),
    PRIMARY KEY(scope,mail,sha));`);
 }
 claim(scope:string,id:string){
  if(!this.db.prepare('INSERT OR IGNORE INTO mail_uploads VALUES(?,?,?,?)').run(scope,id,Date.now(),'[]').changes)
   throw new KTeamError('aimp_file_already_submitted',409);
 }
 receipts(scope:string,id:string,rows:FileReceipt[]){
  this.db.prepare('UPDATE mail_uploads SET receipts=? WHERE scope=? AND id=?').run(JSON.stringify(rows),scope,id);
 }
 previous({scope,peer,event,nonce,digest}:VerifiedMail){
  const rows=this.db.prepare('SELECT mail,event,nonce,digest FROM mail_files WHERE scope=? AND peer=? AND (event=? OR nonce=?)')
   .all(scope,peer,event,nonce);
  const first=rows[0];
  if(!first)return;
  return rows.length===1&&first.event===event&&first.nonce===nonce&&first.digest===digest?String(first.mail):false;
 }
 remember(mail:string,entry:VerifiedMail){
  const {scope,peer,thread,event,nonce,digest,files,card}=entry;
  const old=this.previous(entry);
  if(old!==undefined)return old===mail;
  this.db.exec('BEGIN IMMEDIATE');
  try{
   if(!this.db.prepare('INSERT OR IGNORE INTO mail_files VALUES(?,?,?,?,?,?,?,?,?,?)')
    .run(scope,mail,peer,thread,event,nonce,digest,JSON.stringify(files.map(metadata)),card?JSON.stringify(card):null,Date.now()).changes){
    this.db.exec('ROLLBACK');return false;
   }
   const save=this.db.prepare('INSERT OR IGNORE INTO mail_content VALUES(?,?,?,?,?)');
   for(const file of files){
    // Bridge already owns the verified direct file. Never duplicate its contents in SQLite.
    if('transfer' in file)save.run(scope,mail,file.sha256,null,file.transfer);
    else save.run(scope,mail,file.sha256,Buffer.from(file.data,'base64'),null);
   }
   this.db.exec('COMMIT');return true;
  }catch(error){this.db.exec('ROLLBACK');throw error;}
 }
 project(scope:string,letters:AimpLetter[]){
  const select=this.db.prepare('SELECT metadata FROM mail_files WHERE scope=? AND mail=? AND peer=? AND thread=?');
  return letters.map(letter=>{
   const row=select.get(scope,letter.id,letter.address,letter.thread??'');
   return row?{...letter,files:JSON.parse(String(row.metadata)) as MailFile[]}:letter;
  });
 }
 cards(scope:string){
  const cards=new Map<string,CardSummary>();
  const rows=this.db.prepare('SELECT card FROM mail_files WHERE scope=? AND card IS NOT NULL AND saved>? ORDER BY saved DESC')
   .all(scope,Date.now()-86400000);
  for(const row of rows){
   const item=JSON.parse(String(row.card)) as CardSummary;
   if(item.expires>Date.now()&&!cards.has(item.peer))cards.set(item.peer,item);
  }
  return [...cards.values()];
 }
 card(scope:string,peer:string,id:string){
  const row=this.db.prepare(`SELECT data FROM mail_content JOIN mail_files USING(scope,mail)
    WHERE scope=? AND peer=? AND sha=? AND card IS NOT NULL AND saved>? LIMIT 1`).get(scope,peer,id,Date.now()-86400000);
  if(!row||!(row.data instanceof Uint8Array)||hash(Buffer.from(row.data))!==id)throw new KTeamError('aimp_receive_card_required',409);
  return Buffer.from(row.data);
 }
 copy(scope:string,input:unknown,direct:(id:string)=>Buffer){
  const args=record(input);
  fields(args,['mail','name','sha256']);
  const {mail,name,sha256}=args;
  if(typeof mail!=='string'||typeof name!=='string'||!hex64(sha256))throw fileError();
  const row=this.db.prepare(`SELECT data,transfer,metadata FROM mail_content JOIN mail_files USING(scope,mail)
    WHERE scope=? AND mail=? AND sha=?`).get(scope,mail,sha256);
  if(!row)throw fileError();
  const file=(JSON.parse(String(row.metadata)) as MailFile[]).find(v=>v.name===name&&v.sha256===sha256);
  if(!file)throw fileError();
  const data=typeof row.transfer==='string'?direct(row.transfer):row.data instanceof Uint8Array?Buffer.from(row.data):undefined;
  if(!data||data.length!==file.bytes||hash(data)!==sha256)throw fileError();
  return {name,sha256,data:data.toString('base64')};
 }
}
