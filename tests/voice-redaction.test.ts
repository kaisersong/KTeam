import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {readFileSync,rmSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {redactControlSnapshot,redactVoiceTranscript,type RedactionCategory} from '../src/protocol/voice-redaction.js';
import {voiceInstructions} from '../src/service/voice-context.js';
import {compactVoiceReadPrompt,VoiceControlSession} from '../src/service/voice-control.js';
import {outboundTranscript} from '../src/service/voice-diagnostics.js';
import {localVoiceChoice} from '../src/service/voice-local-model.js';
import {isolateRuntimeProfile,privateTempDir} from './helpers/private-temp.js';

const cases:Record<RedactionCategory,string[]>={
 paymentCard:['4111 1111 1111 1111','4111\u00a01111\u00a01111\u00a01111','4111　1111　1111　1111','4111.1111.1111.1111',
  '5555-5555-5555-4444','4222222222222','4000000000000000006'],
 secureFieldValue:['password="a secret phrase"','passcode: hunter42','密码是松树和云'],
 apiKey:['sk-','sk-proj-','sk-ant-','AIza','ghp_','gho_','github_pat_','xoxb-','xoxa-','xoxp-','xoxr-','xoxs-','AKIA','npm_','gsk_',
  'ghu_','ghs_','ghr_','ASIA','sk_live_','sk_test_','rk_live_','glpat-','hf_','ya29.','LTAI','AKID','api_key = ','apikey: '].map(prefix=>prefix+'K9MmQx72_Vt4z9'),
 privateKey:['-----BEGIN RSA PRIVATE KEY-----\nRkFLRUtFWQ==\n-----END RSA PRIVATE KEY-----','-----BEGIN PRIVATE KEY-----\ntruncated'],
 bearerToken:['Authorization: Bearer access.tok-12+/=='],
 basicAuth:['Basic dXNlcjpwYXNz'],
 credentialedURL:['https://user:p%40ss@example.test:8080/path'],
 jwt:['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.ab_C-D'],
 sessionCookie:['Cookie: a=private; b=secret','Set-Cookie: id=private; Path=/','sessionid=random-value','JSESSIONID=abc123'],
 otp:['验证码为 4917','校验码：13579','动态码 123456','OTP is 654321','verification code: 1234567','one-time code 12345678','2FA code: 9876','135791 is your verification code']
};

for(const [category,examples] of Object.entries(cases)){
 test('转写及嵌套快照脱敏 '+category,()=>{
  for(const example of examples){
   const {text,summary}=redactVoiceTranscript(example);
   assert.deepEqual(summary,{totalCount:1,categories:{[category]:1}});
   assert.match(text,/\[REDACTED\]/u);
   if(category==='credentialedURL')assert.equal(text,'https://[REDACTED]@example.test:8080/path');
   else assert.doesNotMatch(text,/K9MmQx72|private|secret|hunter42|松树|RkFL|truncated|access\.tok|dXNlcj|eyJ|random-value|abc123|\d{4}/u);
   const source={windows:[{children:[{id:1234,role:'AXStaticText',value:example}]}]};
   const result=redactControlSnapshot(source);
   assert.deepEqual(result.summary,summary);
   assert.equal(result.snapshot.windows[0]!.children[0]!.value,text);
   assert.equal(source.windows[0]!.children[0]!.value,example);
   assert.equal(redactVoiceTranscript(text).text,text);
  }
 });
}

test('认证头、引号及 URL 用户信息完整遮蔽，保留下游路径',()=>{
 for(const [input,expected] of [
  ['Basic "dXNlcjpwYXNz"','Basic "[REDACTED]"'],
  ['Authorization: Basic Opaque','Authorization: Basic [REDACTED]'],
  ['Bearer "xYz-123.abc+/=="','Bearer "[REDACTED]"'],
  ["Bearer 'abc123'","Bearer '[REDACTED]'"],
  ['Authorization: Token abc123','Authorization: Token [REDACTED]'],
  ['{"Set-Cookie":"id=hidden; Path=/","ok":true}','{"Set-Cookie":"[REDACTED]","ok":true}'],
  ['csrf_token=abc123&ok=yes','csrf_token=[REDACTED]&ok=yes']
 ] as const){
  assert.equal(redactVoiceTranscript(input).text,expected);
  assert.equal(redactVoiceTranscript(expected).text,expected);
 }
 for(const user of ['token','user:p/ass','user:p%2Fass%40x','user:p@ss/?#x']){
  const url='https://'+user+'@git.example.com/repo.git';
  assert.equal(redactVoiceTranscript(url).text,'https://[REDACTED]@git.example.com/repo.git');
 }
});

test('复合密钥、口述密码和控件属性按语义脱敏',()=>{
 for(const name of ['db_password','userPassword','passwd','pwd','secret','user_secret','aws_secret_access_key',
  'access_token','refresh_token','client_secret','口令','密钥','PIN','pin','password','passcode']){
  for(const separator of ['=',': ','：']){
   const result=redactVoiceTranscript(name+separator+'abc123');
   assert.equal(result.text,name+separator+'[REDACTED]');
   assert.deepEqual(result.summary.categories,{secureFieldValue:1});
  }
  assert.deepEqual(redactControlSnapshot({[name]:123456,id:123456}).snapshot,{[name]:'[REDACTED]',id:123456});
 }
 for(const prefix of ['密码 ','password ','password is ','PIN: ']){
  assert.equal(redactVoiceTranscript(prefix+'884812').text,prefix+'[REDACTED]');
 }
 for(const secret of ['abc123','!abc123','"a b c"']){
  assert.equal(redactVoiceTranscript('password '+secret).text,'password [REDACTED]');
 }
 assert.deepEqual(redactControlSnapshot({csrf_token:'abc','Set-Cookie':'abc'}).snapshot,
  {csrf_token:'[REDACTED]','Set-Cookie':'[REDACTED]'});
});

test('清理快照键名并截断循环，重复引用仍按各自控件语义处理',()=>{
 const shared={value:'普通文字'};
 const list:unknown[]=[];
 const source={'Bearer hidden':shared,controls:[{type:'password',children:[shared]},shared],list};
 list.push(source,list);
 const result=redactControlSnapshot(source);
 assert.deepEqual(result.snapshot,{'Bearer [REDACTED]':shared,controls:[
  {type:'password',children:[{value:'[REDACTED]'}]},shared],list:['[REDACTED]','[REDACTED]']});
 assert.deepEqual(result.summary.categories,{bearerToken:1,secureFieldValue:1});
 assert.equal(list[0],source);
});

test('短信和口述验证码完整遮蔽分组数字，保留包装及上下文',()=>{
 for(const [prefix,code,suffix] of [
  ['Your verification code is ','123-456',''],['验证码是 ','123 456',''],['验证码为【','654321','】'],
  ['验证码「','654321','」'],['','G-654321',' is your verification code'],['验证码好像是 ','654321',''],
  ['OTP (','G-123 456',')'],['2FA code: [','123456',']'],['验证码"','123456','"'],["OTP '",'123456',"'"],
  ['one-time password is ','123-456','']
 ] as const){
  const result=redactVoiceTranscript(prefix+code+suffix);
  assert.equal(result.text,prefix+'[REDACTED]'+suffix);
  assert.deepEqual(result.summary.categories,{otp:1});
  assert.equal(redactControlSnapshot({label:'验证码',value:code,id:654321}).snapshot.value,'[REDACTED]');
 }
});

test('无签名、填充和加密令牌以及 PGP 私钥整段脱敏',()=>{
 for(const token of ['eyJhbGciOiJub25lIn0.eyJzdWIiOiIxIn0.','eyJhbGciOiJub25lIn0=.e30=.abc_-=',
  'eyJhbGciOiJSU0EifQ.key.iv.cipher.tag','eyJhbGciOiJkaXIifQ==..iv.cipher.tag==']){
  assert.equal(redactVoiceTranscript(token).text,'[REDACTED]');
 }
 assert.equal(redactVoiceTranscript('-----BEGIN PGP PRIVATE KEY BLOCK-----\nabc\n-----END PGP PRIVATE KEY BLOCK----- 后文').text,
  '[REDACTED] 后文');
});

test('控件语义覆盖任意内容，保留编号、角色和普通相邻控件',()=>{
 for(const descriptor of [{role:'AXSecureTextField'},{subrole:'AXSecureTextField'},{label:'确认密码'},
  {type:'password'},{name:'Passcode'},{is_password:true},{secure:true}]){
  const source={...descriptor,id:9087,value:'松树',content:'white clouds',text:'独立口令'};
  const {snapshot,summary}=redactControlSnapshot([source,{id:9088,value:'普通输入'}]);
  assert.deepEqual(snapshot,[{...source,value:'[REDACTED]',content:'[REDACTED]',text:'[REDACTED]'},{id:9088,value:'普通输入'}]);
  assert.deepEqual(summary,{totalCount:3,categories:{secureFieldValue:3}});
 }
 assert.equal(redactControlSnapshot({label:'验证码',value:'012345',id:1234}).snapshot.value,'[REDACTED]');
 assert.deepEqual(redactControlSnapshot({role:'AXSecureTextField',children:[{id:4,value_description:'hidden'}]}).snapshot,
  {role:'AXSecureTextField',children:[{id:4,value_description:'[REDACTED]'}]});
 assert.equal(redactControlSnapshot({value:4111111111111111}).snapshot.value,'[REDACTED]');
 assert.throws(()=>redactControlSnapshot({toJSON:()=> 'untrusted'}),/voice_snapshot_invalid/);
});

test('相邻数字和嵌套凭证不遮蔽更长的敏感值',()=>{
 assert.equal(redactVoiceTranscript('第 2 4111111111111111 4').text,'第 2 [REDACTED] 4');
 assert.equal(redactVoiceTranscript('Bearer sk-abc.xyz/secret==').text,'Bearer [REDACTED]');
 assert.deepEqual(redactVoiceTranscript('sk-one sk-two').summary,{totalCount:2,categories:{apiKey:2}});
 assert.equal(redactVoiceTranscript('验证码'+' '.repeat(16000)).summary.totalCount,0);
});

test('普通数字、日期、地址、金额、控件及非有效卡号原样保留',()=>{
 const snapshot={controls:[{id:654321,role:'AXButton',label:'获取验证码'},{id:1234,role:'AXTextField',value:'端口 8080'}],
  text:['请打开设置，点第二个按钮','open basic settings','Basic Settings','Basic Info','Basic Plan',
   'BASIC SETTINGS','Basic QWxhZGRpbg==','Basic 123456','密码错了','密码不对','修改密码','spin: 1234',
   '验证码 2026/12/24','OTP 1234.56 元','验证码 1234 元','端口 8080','https://example.test/user@host',
   '4111.1111.1111.1112','123-456','123 456','控件 ID 654321','task-1234','disk-space','2026-12-24 14:25','价格 1234.56 元','http://localhost:8080/a?count=5678',
   'https://example.test/guide','4111-1111-1111-1112','订单号 12345678','OTP 设置在 2026 年','验证码按钮编号 1234','2FA 2026-12-24']};
 for(const text of snapshot.text)assert.equal(redactVoiceTranscript(text).text,text);
 assert.deepEqual(redactControlSnapshot(snapshot),{snapshot,summary:{totalCount:0,categories:{}}});
});

test('规划、压缩、通话历史和诊断不含凭证，重复及日志写失败仍强制脱敏',t=>{
 const root=privateTempDir(join(tmpdir(),'voice-privacy-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const session=new VoiceControlSession(undefined,root);
 const text='读出当前内容 Bearer dontRepeatMe，验证码 864257';
 const controlId=session.audio({action:'transcribe',audioBase64:'',id:randomUUID()},0,1).finish({text});
 assert.ok(controlId);
 const step=session.claim({controlId,step:1,sequence:1,app:'sk-proj-appPrivate',results:[],
  controls:[{id:42,role:'AXSecureTextField',label:'输入',value:'privateText',actions:[]}],
  previous:{draft:'sessionid=lastDraft'}},0);
 const prompt=step.prompt;
 const context=voiceInstructions({id:'id',name:'sk-proj-appPrivate'},'room',[
  {roomId:'room',sender:{kind:'user'},sourceRef:{kind:'aimp_l0'},text}
 ],value=>value,root);
 const log=readFileSync(join(root,'voice-redaction.jsonl'),'utf8');
 for(const output of [prompt,compactVoiceReadPrompt(prompt),context,log])
  assert.doesNotMatch(output,/dontRepeatMe|864257|appPrivate|privateText|lastDraft/);
 assert.match(context,/读出当前内容/);
 const rows=log.trim().split('\n').map(row=>JSON.parse(row));
 assert.deepEqual(rows,[
  {totalCount:2,categories:{bearerToken:1,otp:1}},
  {totalCount:3,categories:{apiKey:1,secureFieldValue:1,sessionCookie:1}},
  {totalCount:1,categories:{apiKey:1}},
  {totalCount:2,categories:{bearerToken:1,otp:1}}
 ]);
 assert.equal(outboundTranscript('sk-abc sk-abc',join(root,'absent')),'[REDACTED] [REDACTED]');
});

test('本地决策请求实际到达回环服务时只含脱敏问题和候选，拒绝授权不发请求',async t=>{
 isolateRuntimeProfile(t);
 const root=privateTempDir(join(tmpdir(),'voice-local-privacy-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const bodies:string[]=[];
 const server=createServer(async(req,res)=>{
  let body='';for await(const chunk of req)body+=chunk;
  bodies.push(body);
  res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{role:'assistant',content:'7'}}]}));
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 t.after(()=>{server.closeAllConnections();server.close();});
 const address=server.address();
 assert.ok(address&&typeof address==='object');
 const target={model:'fixture',url:'http://127.0.0.1:'+address.port+'/v1/chat/completions'};
 const request=(reserve:()=>Promise<void>)=>localVoiceChoice(target,'验证码 927413',[{id:7,label:'ghp_privateKey42'}],
  new AbortController().signal,reserve,5000,root);
 await assert.rejects(request(async()=>{throw Error('denied');}),/denied/);
 assert.equal(bodies.length,0);
 assert.equal((await request(async()=>{})).id,7);
 assert.equal(bodies.length,1);
 const rows=readFileSync(join(root,'voice-redaction.jsonl'),'utf8').trim().split('\n').map(row=>JSON.parse(row));
 assert.deepEqual(rows.slice(-2),[{totalCount:1,categories:{otp:1}},{totalCount:1,categories:{apiKey:1}}]);
 assert.doesNotMatch(bodies[0]!,/927413|privateKey42/);
 assert.deepEqual(JSON.parse(JSON.parse(bodies[0]!).messages[1].content),{
  question:'验证码 [REDACTED]',controls:[{id:7,label:'[REDACTED]'}]});
});
