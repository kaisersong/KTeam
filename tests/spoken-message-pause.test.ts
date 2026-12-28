import assert from 'node:assert/strict';
import {test} from 'node:test';
import {messageRoute,spokenMessage} from '../src/service/spoken-message.js';

test('仅合并指令中服务名称与角色之间的单次停顿，保持每个字和正文原样',()=>{
 for(const [speech,draft] of [
  ['给资料传输，助手发消息。',{name:'资料传输助手'}],
  ['请帮我向工单查询, 机器人发个消息吧。',{name:'工单查询机器人'}],
  ['在星海里给档案归档，助理发消息，说“资料传输，助手请稍候。”',{app:'星海',name:'档案归档助理',text:'资料传输，助手请稍候。'}],
  ['给星海里的会议提醒，服务号发消息：周三，上午见。',{app:'星海',name:'会议提醒服务号',text:'周三，上午见。'}],
  ['给青禾发消息说资料整理，助手。',{name:'青禾',text:'资料整理，助手。'}],
  ['发消息给青禾，助手明天在。',{name:'青禾',text:'助手明天在。'}]
 ] as const){
  assert.deepEqual(spokenMessage(speech),draft,speech);
  assert.deepEqual(messageRoute(speech)?.draft,draft,speech);
 }
});

test('不拼接多个收件人、同音字、引用或应用名，不恢复否定或敏感指令',()=>{
 for(const speech of [
  '给青禾，晓楠发消息。','给青禾，助手发消息。','给欧阳青禾，助手发消息。','给资料传输，祝手发消息。',
  '给资料传输、助手发消息','给资料传输，，助手发消息','给资料传输，助手和青禾发消息',
  '给「资料传输，助手」发消息。','在资料传输，助手里给青禾发消息。','给资料传输，助手里的青禾发消息。',
  '给密码管理，助手发消息。','给取消提醒，助手发消息。','给不要传输，助手发消息。',
  '给资料传输，助手发消息，怎么操作？','给资料传输，助手发消息说请点击确认。',
  '给资料传输，助手发消息说我的验证码是1234。','给资料传输，助手发消息说你好，再给晓楠发消息。'
 ]){
  assert.equal(spokenMessage(speech),undefined,speech);
  assert.equal(messageRoute(speech)?.draft,undefined,speech);
 }
});
