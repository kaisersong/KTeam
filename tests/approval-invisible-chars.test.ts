import {test} from 'node:test';
import assert from 'node:assert/strict';
import {annotateApprovalText,approvalTextTokens,hasApprovalControl} from '../src/protocol/approval-invisible-chars.js';
import {mobileApprovalCard} from '../src/protocol/mobile-approval-card.js';

const warning='含隐藏或方向控制字符，请核对后再批准';
const literal='\\u{202E} \\u202E U+202E';

test('every hidden scalar has one badge token and one inline marker, including supplementary tags',()=>{
 const ranges=[[0,8],[11,12],[14,31],[127,159],[0x200b,0x200f],[0x202a,0x202e],
  [0x2060,0x2064],[0x2066,0x2069],[0xe0000,0xe007f]] as const;
 const points=[0xad,0x34f,0x61c,0x180e,0xfeff];
 for(const [first,last] of ranges)for(let n:number=first;n<=last;n++)points.push(n);
 for(const codePoint of points){
  const label='U+'+codePoint.toString(16).toUpperCase().padStart(4,'0');
  const value='中'+String.fromCodePoint(codePoint)+'A';
  assert.deepEqual(approvalTextTokens(value),[{kind:'text',text:'中'},{kind:'control',codePoint,label},{kind:'text',text:'A'}]);
  assert.equal(annotateApprovalText(value),'中⟪'+label+'⟫A');
 }
 const plain='中文 😀 العربية\t\r\n'+literal;
 assert.equal(hasApprovalControl(plain),false);
 assert.equal(annotateApprovalText(plain),plain);
});

test('ordinary mobile projection preserves bytes, key order and literal escapes, ignoring undisplayed input',()=>{
 const display=JSON.stringify({command:'echo '+literal+'\t\r\n'},null,2);
 const row={toolName:'bash',display,hash:'bound',input:{command:'private\u202e'}};
 const card=mobileApprovalCard(row);
 assert.equal('warning' in card,false);
 assert.equal(JSON.stringify(card),JSON.stringify({toolName:'bash',mixedInspection:false,targets:[],parameters:display,
  directories:[],decisions:['deny','allow_once'],hash:'bound'}));
});

test('mobile marks displayed fields only and keeps payload and hash byte-identical',()=>{
 const input={command:'cat 目录/\u200btest\ufeff\u202e\u{e0061}\u0001\b\f '+literal};
 const row={toolName:'bash',display:JSON.stringify(input),input,hash:'unchanged',reason:'确认\u2066',
  directories:['路径\u2067'],operationFacts:[{kind:'delete',target:'file\u2068'}],riskTags:['tag\u2069']};
 const before=JSON.stringify(row);
 const card=mobileApprovalCard(row);
 assert.equal(card.warning,warning);
 assert.equal(card.parameters,JSON.stringify({command:'cat 目录/⟪U+200B⟫test⟪U+FEFF⟫⟪U+202E⟫⟪U+E0061⟫⟪U+0001⟫⟪U+0008⟫⟪U+000C⟫ '+literal}));
 assert.equal(card.reason,'确认⟪U+2066⟫');
 assert.deepEqual(card.directories,['路径⟪U+2067⟫']);
 assert.equal(card.targets[0]?.target,'file⟪U+2068⟫');
 assert.equal(card.risk,'tag⟪U+2069⟫');
 assert.equal(card.hash,row.hash);
 assert.equal(JSON.stringify(row),before);
 assert.deepEqual(mobileApprovalCard(row),card);
 for(const field of ['reason','directory','toolName','display']){
  assert.equal(mobileApprovalCard({[field]:'\u200b'}).warning,warning);
 }
 assert.equal(mobileApprovalCard({display:'{"text":"\\u202e\\udb40\\udc61"}'}).parameters,'{"text":"⟪U+202E⟫⟪U+E0061⟫"}');
 assert.equal(mobileApprovalCard({display:'bad JSON '+literal}).warning,undefined);
});
