import {describe,test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {privateTempDir} from './helpers/private-temp.js';
import {MailConnectors} from '../src/service/mail-connectors.js';
import {MailConnectorService} from '../src/service/mail/mail-connector-service.js';
import {loadMailOAuthApps,OFFICIAL_GMAIL_OAUTH_CLIENT_ID} from '../src/service/mail/mail-oauth-apps.js';
import {MailOAuthFlow} from '../src/service/mail/mail-oauth-flow.js';

describe('mail connectors',{concurrency:1},()=>{

test('connected mail shares one account owner, encrypts secrets, fences revisions and refuses automatic resend',async()=>{
 const root=privateTempDir(join(tmpdir(),'kteam-connected-mail-')),previous=process.env.KTEAM_MODEL_CONFIG_DIR;process.env.KTEAM_MODEL_CONFIG_DIR=root;const first=new MailConnectors(),second=new MailConnectors();
 try{const service=await (first as any).get();assert.equal(service,await (second as any).get());const store=service.deps.store,id='a'.repeat(32),secret='FICTIONAL_MAIL_PASSWORD';store.put({id,provider:'qq',email:'fixture@example.invalid',host:'imap.qq.com',port:993,allowSend:false,revision:1,auth:{kind:'password',password:secret}},0,'user');const view=await second.view();assert.equal(view.accounts[0].id,id);assert(!JSON.stringify(view).includes(secret));const encrypted=readFileSync(join(root,'mail-accounts/accounts.enc'));assert.equal(encrypted.subarray(0,4).toString(),'KTM1');assert(!encrypted.includes(Buffer.from(secret)));
 await assert.rejects(first.control({action:'access',value:{id,expectedRevision:2,allowSend:true}}),/mail_stale_account/);await assert.rejects(first.control({action:'oauth',value:{provider:'gmail',clientId:'fixture',expectedRevision:0,allowSend:false},requestSource:'agent'}),/unknown_field/);
 const tools=await first.tools(),send=tools.find((t:any)=>t.definition.name==='send_connected_mail');assert(send);assert.equal(send.permission,'write');assert(tools.some((t:any)=>t.definition.name==='mail_search'));await assert.rejects(send.execute({accountId:id,requestId:'00000000-0000-4000-8000-000000000001',to:['other@example.invalid'],subject:'fixture',text:'fixture'}),/mail_send_denied/);
 const sending={accountId:id,requestId:'00000000-0000-4000-8000-000000000002',to:['other@example.invalid'],subject:'fixture',text:'fixture'},payloadHash=createHash('sha256').update(JSON.stringify([id,sending.to,sending.subject,sending.text])).digest('hex');const account=store.get(id);store.put({...account,allowSend:true,revision:2},1,'user');store.beginSend({requestId:sending.requestId,accountId:id,revision:2,payloadHash,status:'pending',createdAt:Date.now()},'user');store.finishSend(sending.requestId,payloadHash,'unknown','user');await assert.rejects(send.execute(sending),/mail_send_unknown/);await assert.rejects(send.execute({...sending,requestId:'00000000-0000-4000-8000-000000000003'}),/mail_send_unknown/);
 await first.close();assert.equal((await second.view()).accounts.length,1);await second.control({action:'disconnect',value:{id,expectedRevision:2}});assert.equal((await second.view()).accounts.length,0);
 }finally{await first.close();await second.close();if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=previous;rmSync(root,{recursive:true,force:true});}
});

test('real loopback OAuth callback requires state and PKCE, and cancellation closes the owned listener',async()=>{
 let target='',exchanges=0;const flow=new MailOAuthFlow({openExternal:async url=>{target=url;},authorize:async(_input,code,verifier,_redirect,_signal,assertCurrent)=>{assertCurrent();assert.equal(code,'fixture-code');assert(verifier.length>=43);exchanges++;}});
 try{const state=await flow.start({provider:'gmail',clientId:'fixture-client',expectedRevision:0,allowSend:false},'user');const url=new URL(target),redirect=url.searchParams.get('redirect_uri')!;assert.equal(redirect,'http://127.0.0.1:48176/oauth/callback');assert.equal(url.origin,'https://accounts.google.com');assert.equal(url.searchParams.get('code_challenge_method'),'S256');assert(!url.searchParams.get('scope')!.includes('gmail.send'));
 const wrong=await fetch(redirect+'?state=wrong&code=fixture-code');assert.notEqual(wrong.status,200);assert.equal(exchanges,0);const good=await fetch(redirect+'?state='+encodeURIComponent(url.searchParams.get('state')!)+'&code=fixture-code');assert.equal(good.status,200);assert.match(await good.text(),/return to KTeam/);assert.equal(exchanges,1);assert.equal(flow.getState().phase,'connected');assert(state.operationId);
 await flow.start({provider:'outlook',clientId:'fixture-client',expectedRevision:0,allowSend:false},'user');const cancelled=new URL(target).searchParams.get('redirect_uri')!;await flow.cancel(flow.getState().operationId,'user');assert.equal(flow.getState().phase,'cancelled');await assert.rejects(fetch(cancelled));
 }finally{flow.dispose();}
});

test('official OAuth configuration is provider-specific and contains no bundled credentials',()=>{
 const official=loadMailOAuthApps({});
 assert.deepEqual(official,{gmail:{clientId:OFFICIAL_GMAIL_OAUTH_CLIENT_ID}});
 assert.equal('clientSecret' in (official.gmail??{}),false);
 assert.deepEqual(loadMailOAuthApps({KTEAM_GMAIL_OAUTH_CLIENT_ID:'invalid id',KTEAM_OUTLOOK_OAUTH_CLIENT_ID:' fixture-outlook '}),{outlook:{clientId:'fixture-outlook'}});
});

test('OAuth host resolves official apps, preserves manual fallback, and recovers from a busy port',async()=>{
 const root=privateTempDir(join(tmpdir(),'kteam-mail-oauth-'));
 const previous=process.env.KTEAM_MODEL_CONFIG_DIR;
 process.env.KTEAM_MODEL_CONFIG_DIR=root;
 const owner=new MailConnectors();
 const occupied=createServer();
 let service:MailConnectorService|undefined;
 try{
  const {store}=(await (owner as any).get()).deps;
  const secret='fixture-gmail-public-client-parameter';
  const apps=loadMailOAuthApps({KTEAM_GMAIL_OAUTH_CLIENT_ID:'fixture-gmail',KTEAM_GMAIL_OAUTH_CLIENT_SECRET:secret});
  const launches:URL[]=[];
  const redirect='http://127.0.0.1:48176/oauth/callback';
  let failExchange=true;
  service=new MailConnectorService({
   store,oauthApps:apps,
   openExternal:async url=>{launches.push(new URL(url));},
   fetch:async (url,init)=>{
    if(url==='https://oauth2.googleapis.com/token'){
     const params=init?.body as URLSearchParams;
     assert.equal(params.get('client_id'),'fixture-gmail');
     assert.equal(params.get('client_secret'),secret);
     assert.equal(params.get('redirect_uri'),redirect);
     assert.equal(params.get('code'),'fixture-code');
     assert.equal(createHash('sha256').update(params.get('code_verifier')!).digest('base64url'),launches.at(-1)?.searchParams.get('code_challenge'));
     if(failExchange)return new Response(null,{status:400});
     return Response.json({scope:'https://www.googleapis.com/auth/gmail.readonly',access_token:'fixture-access',refresh_token:'fixture-refresh'});
    }
    assert.equal(url,'https://gmail.googleapis.com/gmail/v1/users/me/profile');
    return Response.json({emailAddress:'oauth@example.invalid'});
   },
  });
  const host=service;
  assert.deepEqual(host.getOAuthAvailability(),{gmail:true,outlook:false});
  const gmail={provider:'gmail',allowSend:false,expectedRevision:0} as const;
  const outlook={...gmail,provider:'outlook'} as const;
  assert.throws(()=>host.beginOAuth(gmail,'agent'),/mail_user_only/);
  assert.throws(()=>host.beginOAuth({...gmail,clientId:'fixture-override'},'user'),/mail_invalid_input/);
  assert.throws(()=>host.beginOAuth({...gmail,clientSecret:'fixture-override'},'user'),/mail_invalid_input/);
  assert.throws(()=>host.beginOAuth(outlook,'user'),/mail_invalid_input/);

  await new Promise<void>((resolve,reject)=>{occupied.once('error',reject);occupied.listen(48176,'127.0.0.1',resolve);});
  await assert.rejects(host.beginOAuth(gmail,'user'),/mail_authorization_port_in_use/);
  assert.equal(host.getOAuthState().errorCode,'mail_authorization_port_in_use');
  assert.equal(launches.length,0);
  await new Promise<void>(resolve=>occupied.close(()=>resolve()));

  await host.beginOAuth(gmail,'user');
  await assert.rejects(host.beginOAuth(gmail,'user'),/mail_authorization_busy/);
  const callback=async()=>{
   const url=launches.at(-1)!;
   assert.equal(url.searchParams.get('client_id'),'fixture-gmail');
   assert.equal(url.searchParams.get('redirect_uri'),redirect);
   assert.equal(url.searchParams.has('client_secret'),false);
   return fetch(redirect+'?'+new URLSearchParams({state:url.searchParams.get('state')!,code:'fixture-code'}));
  };
  assert.match(await (await callback()).text(),/Could not connect email. Return to KTeam/);
  assert.equal(host.getOAuthState().phase,'failed');
  assert.deepEqual(host.list(),[]);

  failExchange=false;
  await host.beginOAuth(gmail,'user');
  assert.match(await (await callback()).text(),/return to KTeam/);
  const account=host.list()[0]!;
  assert.equal(account.status,'connected');
  assert.equal(account.email,'oauth@example.invalid');
  assert(!JSON.stringify(account).includes(secret));
  assert.equal(store.get(account.id).auth.clientId,'fixture-gmail');
  assert.throws(()=>host.beginOAuth({...gmail,accountId:account.id},'user'),/mail_stale_account/);

  await host.beginOAuth({...outlook,clientId:'fixture-manual'},'user');
  const manual=launches.at(-1)!;
  assert.equal(manual.origin,'https://login.microsoftonline.com');
  assert.equal(manual.searchParams.get('client_id'),'fixture-manual');
  assert.equal(manual.searchParams.get('redirect_uri'),redirect);
  const denied=await fetch(redirect+'?'+new URLSearchParams({state:manual.searchParams.get('state')!,error:'access_denied'}));
  assert.match(await denied.text(),/Return to KTeam/);
  assert.equal(host.getOAuthState().phase,'failed');

  host.dispose();
  service=new MailConnectorService({
   store,oauthApps:loadMailOAuthApps({KTEAM_GMAIL_OAUTH_CLIENT_ID:'',KTEAM_OUTLOOK_OAUTH_CLIENT_ID:'fixture-outlook'}),
   openExternal:async url=>{launches.push(new URL(url));},
  });
  assert.deepEqual(service.getOAuthAvailability(),{gmail:false,outlook:true});
  const waiting=await service.beginOAuth(outlook,'user');
  const officialOutlook=launches.at(-1)!;
  assert.equal(officialOutlook.origin,'https://login.microsoftonline.com');
  assert.equal(officialOutlook.searchParams.get('client_id'),'fixture-outlook');
  assert.equal(officialOutlook.searchParams.get('redirect_uri'),redirect);
  assert.equal((await service.cancelOAuth(waiting.operationId,'user')).phase,'cancelled');
 }finally{
  service?.dispose();
  if(occupied.listening)await new Promise<void>(resolve=>occupied.close(()=>resolve()));
  await owner.close();
  if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=previous;
  rmSync(root,{recursive:true,force:true});
 }
});
});
