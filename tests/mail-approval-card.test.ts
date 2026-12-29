import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {mailApprovalCopy} from '../src/protocol/mail-approval-front.js';
import {withClickDom} from './helpers/react-act-dom.js';

const secret='RAW_SECRET_NOT_ON_THE_CARD';
const tail='BODY_END_NOT_IN_THE_PREVIEW';
const requestId='request-stays-in-technical-details';
const accountId='a'.repeat(32);
const body='BODY_START '+('正文'.repeat(400))+' '+tail;

function connectedDisplay(){
 return JSON.stringify({
  accountId,requestId,password:'<redacted>',
  to:['one@example.test','two@example.test'],
  subject:'周报主题',
  text:body,
 },null,2);
}
function legacyDisplay(){
 return JSON.stringify({
  accountId:'legacy-account-id',
  to:'"Li, Wei" <wei@example.test>, other@example.test',
  subject:'旧邮件主题',
  body:'<script>alert(1)</script>',
  text:secret,
 });
}

async function load(contents:string,alias?:Record<string,string>){
 const output=await build({
  stdin:{contents,resolveDir:process.cwd(),loader:'tsx'},
  bundle:true,platform:'node',format:'esm',write:false,packages:'external',jsx:'automatic',
  tsconfigRaw:{compilerOptions:{jsx:'react-jsx'}},
  loader:{'.css':'empty'},
  ...(alias?{alias}:{}),
 });
 const fileText=output.outputFiles?.[0]?.text;
 if(!fileText)throw Error('bundle missing');
 const directory=mkdtempSync(join(process.cwd(),'node_modules/.kteam-mail-card-'));
 const file=join(directory,'render.mjs');
 writeFileSync(file,fileText);
 return {directory,mod:await import(pathToFileURL(file).href)};
}

test('desktop approval cards list both send paths, keep technical details, and expand a long body in place',async()=>{
 await withClickDom(async dom=>{
  const loaded=await load("export {MailApprovalFront} from './desktop/renderer/src/mail-approval-front';export {ToolApprovalCard} from './desktop/renderer/src/harness-status';");
  try{
   const {MailApprovalFront,ToolApprovalCard}=loaded.mod;
   await dom.mount(createElement(MailApprovalFront,{toolName:'send_connected_mail',display:connectedDisplay()}));
   assert.match(dom.markup(),/one@example.test/);
   assert.match(dom.markup(),/two@example.test/);
   assert.match(dom.markup(),/周报主题/);
   assert.match(dom.markup(),/BODY_START/);
   assert.doesNotMatch(dom.markup(),new RegExp(tail));
   assert.match(dom.markup(),new RegExp(mailApprovalCopy.expand));
   assert.doesNotMatch(dom.markup(),/password/);
   assert.doesNotMatch(dom.markup(),new RegExp(requestId));
   assert.doesNotMatch(dom.markup(),new RegExp(accountId));
   await dom.click(mailApprovalCopy.expand);
   assert.match(dom.markup(),new RegExp(tail));
   assert.match(dom.markup(),new RegExp(mailApprovalCopy.collapse));
   await dom.click(mailApprovalCopy.collapse);
   assert.doesNotMatch(dom.markup(),new RegExp(tail));
   assert.match(dom.markup(),new RegExp(mailApprovalCopy.expand));

   const legacy=renderToStaticMarkup(createElement(MailApprovalFront,{toolName:'send_mail',display:legacyDisplay()}));
   assert.match(legacy,/wei@example.test/);
   assert.match(legacy,/other@example.test/);
   assert.match(legacy,/旧邮件主题/);
   assert.match(legacy,/&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
   assert.doesNotMatch(legacy,/<script>alert/);
   assert.doesNotMatch(legacy,new RegExp(secret));
   assert.doesNotMatch(legacy,new RegExp(mailApprovalCopy.expand));

   const approval={
    id:'tool-approval:mail',toolName:'send_connected_mail',display:connectedDisplay(),hash:'hash',
    expiresAt:Date.now()+60000,canAlways:false,jobId:'job',cwd:'/tmp/fixture',
    change:{kind:'mail',account:'sender@example.test',recipients:2},
    reason:'此工具操作尚未获得授权。',
    input:{to:['hidden@example.test'],subject:'隐藏主题',text:secret},
   };
   await dom.mount(createElement(ToolApprovalCard,{approval,onDecide:async()=>{}}));
   const collapsed=dom.markup();
   const front=collapsed.slice(0,collapsed.indexOf('技术详情'));
   assert.match(collapsed,/发送邮件/);
   assert.match(front,/从 sender@example.test 向 2 位收件人发送新邮件/);
   assert.match(front,/one@example.test/);
   assert.match(front,/周报主题/);
   assert.match(front,/BODY_START/);
   assert.doesNotMatch(front,new RegExp(tail));
   assert.doesNotMatch(front,new RegExp(secret));
   assert.doesNotMatch(front,new RegExp(requestId));
   assert.match(collapsed,/技术详情/);
   assert.match(collapsed,new RegExp(tail));
   assert.doesNotMatch(collapsed,new RegExp(secret));
   assert.doesNotMatch(collapsed,/长期允许/);
   assert.match(collapsed,/仅本次允许/);
   assert.match(collapsed,/拒绝/);
   await dom.click(mailApprovalCopy.expand);
   const opened=dom.markup();
   const openedFront=opened.slice(0,opened.indexOf('技术详情'));
   assert.match(openedFront,new RegExp(tail));
   assert.match(opened,new RegExp(mailApprovalCopy.collapse));
   assert.match(opened,/技术详情/);
   assert.doesNotMatch(opened,new RegExp(secret));
   await dom.click(mailApprovalCopy.collapse);
   const closed=dom.markup();
   assert.doesNotMatch(closed.slice(0,closed.indexOf('技术详情')),new RegExp(tail));

   const legacyCard=renderToStaticMarkup(createElement(ToolApprovalCard,{
    approval:{...approval,toolName:'send_mail',display:legacyDisplay(),change:undefined,input:{body:secret,to:'hidden@example.test',subject:'隐藏'}},
    onDecide:async()=>{},
   }));
   const legacyFront=legacyCard.slice(0,legacyCard.indexOf('技术详情'));
   assert.match(legacyFront,/发送邮件/);
   assert.match(legacyFront,/wei@example.test/);
   assert.match(legacyFront,/旧邮件主题/);
   assert.match(legacyFront,/&lt;script&gt;/);
   assert.doesNotMatch(legacyFront,new RegExp(secret));
   assert.match(legacyCard,/技术详情/);
   assert.doesNotMatch(legacyCard,/长期允许/);

   const reply=renderToStaticMarkup(createElement(MailApprovalFront,{toolName:'send_connected_mail',display:JSON.stringify({to:['ada@example.test'],subject:'Re: Hello',text:'Thanks',recipientSource:'reply-to',originalFrom:'noreply@example.test'})}));
   assert.match(reply,/ada@example.test/);
   assert.match(reply,/收件人来源/);
   assert.match(reply,/Reply-To/);
   assert.match(reply,/原发件人 From/);
   assert.match(reply,/noreply@example.test/);
   const same=renderToStaticMarkup(createElement(MailApprovalFront,{toolName:'send_connected_mail',display:JSON.stringify({to:['Ada@example.test'],subject:'Re: Hello',text:'Thanks',recipientSource:'reply-to',originalFrom:'ada@example.test'})}));
   assert.match(same,/Ada@example.test/);
   assert.doesNotMatch(same,/收件人来源|Reply-To|原发件人 From/);
   const plain=renderToStaticMarkup(createElement(MailApprovalFront,{toolName:'send_mail',display:JSON.stringify({to:'sender@example.test',subject:'Re: Hello',body:'Thanks'})}));
   assert.doesNotMatch(plain,/收件人来源|Reply-To|原发件人 From/);
  }finally{rmSync(loaded.directory,{recursive:true,force:true});}
 });
});

test('desktop terminal cards show the redacted trigger once before details alongside affected files and mixed-operation warnings',async()=>{
 await withClickDom(async()=>{
  const loaded=await load("export {ToolApprovalCard} from './desktop/renderer/src/harness-status';");
  try{
   const terminalTrigger='sdef "/Applications/Notes.app" > lookup.sdef 2>/dev/null';
   const render=(extra:Record<string,unknown>)=>renderToStaticMarkup(createElement(loaded.mod.ToolApprovalCard,{
    approval:{toolName:'bash',highRisk:true,terminalTrigger,input:{command:secret},expiresAt:Date.now()+60000,
     display:JSON.stringify({command:terminalTrigger+'; head lookup.sdef'}),
     operationFacts:[{kind:'path',target:'/dev/null'},{kind:'overwrite',target:'/workspace/lookup.sdef'}],...extra},
    onDecide:assert.fail,
   }));
   const html=render({});
   const front=html.slice(0,html.indexOf('<details'));
   assert.equal(html.match(/触发确认的命令段/g)?.length,1);
   assert.equal(front.match(/Notes\.app/g)?.length,1);
   assert.match(front,/触发确认的命令段.*sdef .*Notes\.app.*&gt; lookup\.sdef.*写入或覆盖.*\/workspace\/lookup\.sdef/);
   assert.doesNotMatch(front,/head lookup|<code>\/dev\/null<\/code>/);
   assert.match(html,/技术详情.*完整工具参数.*head lookup\.sdef.*复制完整命令/);
   assert.doesNotMatch(html,/授权目录|长期允许|RAW_SECRET/);
   const mixed=render({inspectionRequired:true,terminalTrigger:'rm old.txt',display:JSON.stringify({command:'ls; rm old.txt'}),
    operationFacts:[{kind:'delete',target:'/workspace/old.txt'}]});
   assert.match(mixed.slice(0,mixed.indexOf('<details')),/role="alert".*触发确认的命令段.*rm old\.txt.*删除或清空/);
   for(const trigger of [undefined,'   ']){
    const fallback=render({terminalTrigger:trigger});
    assert.doesNotMatch(fallback,/触发确认的命令段|RAW_SECRET/);
    assert.match(fallback.slice(0,fallback.indexOf('<details')),/待执行命令.*head lookup\.sdef/);
   }
  }finally{rmSync(loaded.directory,{recursive:true,force:true});}
 });
});

test('mobile approval cards list both send paths and expand a long body the same way',async()=>{
 await withClickDom(async dom=>{
  const loaded=await load(
   "export {MailApprovalFront} from './mobile/src/mail-approval-front';",
   {'react-native':join(process.cwd(),'tests/stubs/react-native.tsx')},
  );
  try{
   const {MailApprovalFront}=loaded.mod;
   const colors={text:'#111',muted:'#666'};
   await dom.mount(createElement(MailApprovalFront,{toolName:'send_connected_mail',display:connectedDisplay(),colors}));
   let page=dom.markup();
   assert.match(page,/one@example.test/);
   assert.match(page,/two@example.test/);
   assert.match(page,/周报主题/);
   assert.match(page,/data-testid="mail-body-preview"/);
   assert.match(page,/BODY_START/);
   assert.doesNotMatch(page,new RegExp(tail));
   assert.match(page,new RegExp(mailApprovalCopy.expand));
   assert.doesNotMatch(page,new RegExp(requestId));
   assert.doesNotMatch(page,new RegExp(secret));
   await dom.click(mailApprovalCopy.expand);
   page=dom.markup();
   assert.match(page,/data-testid="mail-body-full"/);
   assert.match(page,new RegExp(tail));
   assert.match(page,new RegExp(mailApprovalCopy.collapse));
   await dom.click(mailApprovalCopy.collapse);
   page=dom.markup();
   assert.match(page,/data-testid="mail-body-preview"/);
   assert.doesNotMatch(page,new RegExp(tail));

   const legacy=renderToStaticMarkup(createElement(MailApprovalFront,{toolName:'send_mail',display:legacyDisplay(),colors}));
   assert.match(legacy,/wei@example.test/);
   assert.match(legacy,/other@example.test/);
   assert.match(legacy,/旧邮件主题/);
   assert.match(legacy,/&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
   assert.doesNotMatch(legacy,/<script>alert/);
   assert.doesNotMatch(legacy,new RegExp(secret));
   assert.doesNotMatch(legacy,new RegExp(mailApprovalCopy.expand));

   const reply=renderToStaticMarkup(createElement(MailApprovalFront,{toolName:'send_connected_mail',display:JSON.stringify({to:['ada@example.test'],subject:'Re: Hello',text:'Thanks',recipientSource:'reply-to',originalFrom:'noreply@example.test'}),colors}));
   assert.match(reply,/ada@example.test/);
   assert.match(reply,/收件人来源/);
   assert.match(reply,/Reply-To/);
   assert.match(reply,/原发件人 From/);
   assert.match(reply,/noreply@example.test/);
   const same=renderToStaticMarkup(createElement(MailApprovalFront,{toolName:'send_connected_mail',display:JSON.stringify({to:['Ada@example.test'],subject:'Re: Hello',text:'Thanks',recipientSource:'reply-to',originalFrom:'ada@example.test'}),colors}));
   assert.match(same,/Ada@example.test/);
   assert.doesNotMatch(same,/收件人来源|Reply-To|原发件人 From/);
   const plain=renderToStaticMarkup(createElement(MailApprovalFront,{toolName:'send_mail',display:JSON.stringify({to:'sender@example.test',subject:'Re: Hello',body:'Thanks'}),colors}));
   assert.doesNotMatch(plain,/收件人来源|Reply-To|原发件人 From/);
  }finally{rmSync(loaded.directory,{recursive:true,force:true});}
 });
});

test('desktop badges identify only actual controls and warn once above all approval content',async()=>{
 await withClickDom(async dom=>{
  const loaded=await load("export {MailApprovalFront} from './desktop/renderer/src/mail-approval-front';export {ToolApprovalCard} from './desktop/renderer/src/harness-status';");
  try{
   const {MailApprovalFront,ToolApprovalCard}=loaded.mod;
   const warning='含隐藏或方向控制字符，请核对后再批准';
   const literal='\\u{202E} U+202E';
   const render=(approval:object)=>renderToStaticMarkup(createElement(ToolApprovalCard,{approval,onDecide:assert.fail}));
   const ordinary={toolName:'bash',display:JSON.stringify({command:literal}),terminalTrigger:literal,input:{command:'private\u202e'}};
   const clean=render(ordinary);
   assert.ok(clean.includes('<code>'+literal+'</code>'));
   assert.doesNotMatch(clean,/<mark|含隐藏|private/);
   const command='cat 目录/\u200bfile\u202e '+literal;
   const row={...ordinary,display:JSON.stringify({command:command+'\u0007'}),terminalTrigger:command,
    directories:['/tmp/\ufeff报告'],operationFacts:[{kind:'overwrite',target:'out\u{e0061}.txt'}],hash:'approved'};
   const before=JSON.stringify(row);
   const html=render(row);
   assert.equal(html.split(warning).length,2);
   assert.ok(html.indexOf(warning)<html.indexOf('<h3>'));
   assert.match(html,/目录\/<mark class="approval-control" title="[^"]*U\+200B" aria-label="[^"]*U\+200B">U\+200B<\/mark>file/);
   assert.ok(html.includes('U+202E</mark> '+literal));
   assert.match(html,/out<mark[^>]*>U\+E0061<\/mark>\.txt/);
   assert.match(html,/U\+FEFF<\/mark>报告/);
   assert.match(html,/U\+0007<\/mark>/);
   assert.doesNotMatch(html,/[\u200b\u202e\ufeff\u{e0061}]/u);
   assert.equal(JSON.stringify(row),before);
   for(const extra of [{cwd:'\u200b'},{reason:'\u2060'},{fileMutation:{path:'a\u200c',operation:'delete'}},{display:'bad\u009f'}]){
    const marked=render({...ordinary,...extra});
    assert.ok(marked.includes(warning)&&marked.includes('<mark'));
   }
   const message=render({toolName:'send_imessage',display:JSON.stringify({recipient:'李\u2066A\u2069',text:'Hello\u2067世界\u2068'})});
   const front=message.split('<details')[0]!;
   assert.ok(front.includes(warning));
   for(const label of ['2066','2067','2068','2069'])assert.ok(front.includes('>U+'+label+'</mark>'));
   const mail={toolName:'send_connected_mail',display:JSON.stringify({to:['收件\u200b@example.test'],subject:'Re: 报告\u202e'+literal,text:'内容\ufeff'})};
   for(const markup of [render(mail).split('<details')[0]!,renderToStaticMarkup(createElement(MailApprovalFront,mail))]){
    assert.equal(markup.split(warning).length,2);
    assert.match(markup,/收件<mark[^>]*>U\+200B<\/mark>@example.test/);
    assert.ok(markup.includes('U+202E</mark>'+literal));
    assert.match(markup,/内容<mark[^>]*>U\+FEFF<\/mark>/);
   }
   await dom.mount(createElement(MailApprovalFront,{toolName:'send_mail',display:JSON.stringify({to:'a@example.test',subject:literal,body:body+'\u202e'})}));
   assert.ok(dom.markup().includes(warning));
   assert.doesNotMatch(dom.markup(),/<mark/);
   await dom.click(mailApprovalCopy.expand);
   assert.match(dom.markup(),/<mark[^>]*>U\+202E<\/mark>/);
  }finally{rmSync(loaded.directory,{recursive:true,force:true});}
 });
});

test('mobile mail front marks addresses, subjects and text while leaving literal escapes alone',async()=>{
 const loaded=await load("export {MailApprovalFront} from './mobile/src/mail-approval-front';",{'react-native':join(process.cwd(),'tests/stubs/react-native.tsx')});
 try{
  const render=(subject:string,to:string,text:string)=>renderToStaticMarkup(createElement(loaded.mod.MailApprovalFront,{
   toolName:'send_connected_mail',display:JSON.stringify({to:[to],subject,text}),colors:{text:'#111',muted:'#666'},
  }));
  assert.doesNotMatch(render('\\u{202E}','user@example.test','普通正文'),/含隐藏|⟪/);
  const html=render('Hello\u202e\\u{202E}','李\u200b@example.test','正文\u{e007f}');
  assert.match(html,/含隐藏或方向控制字符，请核对后再批准.*李⟪U\+200B⟫@example.test.*Hello⟪U\+202E⟫\\u\{202E\}.*正文⟪U\+E007F⟫/);
 }finally{rmSync(loaded.directory,{recursive:true,force:true});}
});
