import {test} from 'node:test';
import assert from 'node:assert/strict';
import {isIncompleteUtterance,isPureFiller,isVoiceConfirmation,prepareVoiceUtterance,stitchUtterances,stripLeadingFillers} from '../src/protocol/voice-utterance.js';

test('纯填充词会被识别，确认和停止用语不会被当成填充词',()=>{
 for(const text of ['嗯','啊','呃','那个','就是','然后呢','嗯。','嗯，那个','啊呃'])
  assert.equal(isPureFiller(text),true,text);
 for(const text of ['好的','好','确认','可以','行','是的','停','停一下','打开设置','那个按钮','就是这个'])
  assert.equal(isPureFiller(text),false,text);
 for(const text of ['好的','好','确认','可以','行','是的','好的。'])
  assert.equal(isVoiceConfirmation(text),true,text);
});

test('句首填充词去掉后保留命令正文，确认答复在等待确认时原样保留',()=>{
 assert.equal(stripLeadingFillers('嗯，打开设置'),'打开设置');
 assert.equal(stripLeadingFillers('那个，点击明细'),'点击明细');
 assert.equal(stripLeadingFillers('就是打开日历'),'打开日历');
 assert.equal(stripLeadingFillers('那个按钮'),'那个按钮');
 assert.equal(prepareVoiceUtterance('嗯。'),'');
 assert.equal(prepareVoiceUtterance('然后呢'),'');
 assert.equal(prepareVoiceUtterance('嗯，停止'),'停止');
 for(const text of ['好的','好','确认','可以','行','是的']){
  assert.equal(prepareVoiceUtterance(text),text);
  assert.equal(prepareVoiceUtterance('嗯，'+text,{awaitingConfirmation:true}),text);
  assert.equal(prepareVoiceUtterance(text,{awaitingConfirmation:true}),text);
 }
});

test('未完片段可拼接，完整短指令不会被当成半句',()=>{
 assert.equal(isIncompleteUtterance('请打开'),true);
 assert.equal(isIncompleteUtterance('点击'),true);
 assert.equal(isIncompleteUtterance('帮我'),true);
 assert.equal(isIncompleteUtterance('打开设置'),false);
 assert.equal(isIncompleteUtterance('停一下'),false);
 assert.equal(isIncompleteUtterance('好的'),false);
 assert.equal(isIncompleteUtterance('下一页'),false);
 assert.equal(stitchUtterances('请打开','设置面板'),'请打开设置面板');
 assert.equal(stitchUtterances('请打开','请打开设置面板'),'请打开设置面板');
});
