import assert from 'node:assert/strict';
import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {MailConnectorService} from '../src/service/mail/mail-connector-service.js';
import {MailAccountStore} from '../src/service/mail/mail-account-store.js';
import {mailReplyDraft} from '../src/protocol/mail-draft.js';
import {privateTempDir} from './helpers/private-temp.js';

test('a selected mail thread saves a draft reply and never sends it',async()=>{
 const root=privateTempDir(join(tmpdir(),'kteam-mail-draft-'));
 const key=randomBytes(32),crypto={isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=>'test',encryptString:(text:string)=>{const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv),bytes=Buffer.concat([cipher.update(text,'utf8'),cipher.final()]);return Buffer.concat([Buffer.from('KTM1'),iv,cipher.getAuthTag(),bytes]);},decryptString:(bytes:Buffer)=>{const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(4,16));decipher.setAuthTag(bytes.subarray(16,32));return Buffer.concat([decipher.update(bytes.subarray(32)),decipher.final()]).toString('utf8');}};
 const store=new MailAccountStore(root,crypto);
 let sends=0,reads=0;
 try{
  const id='a'.repeat(32);
  store.put({id,provider:'imap',email:'fixture@example.invalid',host:'imap.example.invalid',port:993,allowSend:true,smtpHost:'smtp.example.invalid',smtpPort:465,revision:1,auth:{kind:'password',password:'FIXTURE_SECRET'}},0,'user');
  const service=new MailConnectorService({
   store,
   openExternal:async()=>{throw Error('must not open a browser');},
   reader:{
    test:async()=>({ok:true}),
    search:async()=>({messages:[],hasMore:false,coverage:'complete' as const}),
    read:async()=>{reads++;return {id:'msg-1',threadId:'thread-7',subject:'Hello',from:'Ada <ada@example.invalid>',receivedAt:'2026-12-10T00:00:00.000Z',unread:true,body:'Please reply',truncated:false};},
    close(){},
   },
   sender:{send:async()=>{sends++;throw Error('must not send');},close(){}},
  });
  const draft=await service.draftReply({accountId:id,messageId:'msg-1',text:'Thanks, this stays a draft.'},'agent');
  assert.equal(draft.sent,false);
  assert.equal(draft.outbound,'approval_required');
  assert.equal(draft.threadId,'thread-7');
  assert.deepEqual(draft.to,['ada@example.invalid']);
  assert.equal(draft.subject,'Re: Hello');
  assert.equal(sends,0);
  assert.equal(reads,1);
  await assert.rejects(service.draftReply({accountId:id,messageId:'msg-1',text:'Again',send:true},'agent'),/mail_invalid_input/);
  await assert.rejects(service.send({accountId:id,requestId:'00000000-0000-4000-8000-000000000010',to:draft.to,subject:draft.subject,text:draft.text},'agent'),/mail_send_denied/);
  assert.equal(sends,0);
  assert.equal(mailReplyDraft({id:'msg-1',subject:'Re: Hello',from:'ada@example.invalid'},'Still a draft.').subject,'Re: Hello');
  await assert.rejects(service.draftReply({accountId:id,messageId:'msg-1',text:'   '},'user'),/mail_invalid_input/);
 }finally{rmSync(root,{recursive:true,force:true});}
});
