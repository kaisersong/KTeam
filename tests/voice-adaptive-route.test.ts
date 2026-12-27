import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {VoiceControl} from '../src/protocol/voice-control.js';
import {literalVoiceChoice} from '../src/service/voice-focus.js';
import {VoiceLocalPace} from '../src/service/voice-preparation.js';

test('用途短路仅匹配完整且唯一的未选项，图标、部分名称、跨行歧义及旧编号均不能替代',()=>{
 const radio=(id:number,label:string):VoiceControl=>({id,label,role:'AXRadioButton',actions:['click'],value:'未选中'});
 const visible=[radio(3,'路线图'),radio(23,'资料库')];
 const request='请切换到关于路线图的选项卡。';
 const match=(question=request,controls=visible,offer=visible)=>literalVoiceChoice({question,controls:offer},controls);
 assert.equal(match(),3);
 assert.equal(match(request,[...visible].reverse()),3);
 for(const question of ['切换到路线图','请选择关于路线的标签页','请别选择关于路线图的标签页','请选择关于路线图的按钮',
  '请选择关于路线图的标签页吗？','选择关于路线图的标签，接着关闭','选择关于左上角的标签','选择关于第一个的标签']){
  assert.equal(match(question),undefined,question);
 }
 for(const changes of [[...visible,radio(17,'路线图')],[...visible,radio(17,'路线图收藏')],
   [{...visible[0]!,value:'已选中'},visible[1]!],[radio(42,'路线图'),visible[1]!],
   [{...visible[0]!,actions:[]},visible[1]!],[visible[0]!,radio(8,'确认支付')],
   [visible[0]!,radio(3,'第二个')],[visible[0]!,{...visible[1]!,panelLauncher:true}]] satisfies VoiceControl[][])
  assert.equal(match(request,changes),undefined);
 assert.equal(match(request,visible,[radio(3,'私人备注')]),undefined);
});

test('本地等待随当前会话实测变化，连续弃选只暂停相应类型，恢复后可重新使用',()=>{
 const choice=new VoiceLocalPace(),read=new VoiceLocalPace();
 assert.equal(choice.timeout(0),500);
 choice.local(1,100,true);
 assert.equal(choice.timeout(2),250);
 choice.member(240);
 assert.equal(choice.timeout(3),200);
 choice.local(4,110,false);
 choice.local(5,120,true);
 choice.local(6,75,false);
 assert.equal(choice.timeout(7),200);
 choice.local(8,99,false);
 assert.equal(choice.timeout(15007),undefined);
 assert.equal(read.timeout(10),500);
 assert.equal(choice.timeout(15008),200);
 read.member(Number.NaN);
 read.local(11,800,true);
 assert.equal(read.timeout(12),750);
});

test('本段成功的本机画面耗时仅调整首个文本决策上限，已知云端速度、弃选和退避优先',()=>{
 const route=new VoiceLocalPace();
 for(const bad of [-1,0,NaN,Infinity,125])assert.equal(route.timeout(1,bad),500);
 assert.equal(route.timeout(1,632),632);
 assert.equal(route.timeout(1,750),750);
 assert.equal(route.timeout(1,1100),undefined);
 assert.equal(route.timeout(2,625),625);
 assert.equal(route.timeout(2),500);
 route.member(610);
 assert.equal(route.timeout(3,978),undefined);
 assert.equal(route.timeout(3,402),488);
 route.local(4,120,true);
 assert.equal(route.timeout(5,978),280);
 route.local(6,99,false);
 route.local(7,99,false);
 assert.equal(route.timeout(8,978),undefined);
});
