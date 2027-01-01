import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseTeamSource} from '../desktop/plugin-file.js';
import {teamPluginGuide} from '../desktop/team-plugin-guide.js';
import {botPluginAPI} from '../desktop/bot-plugin-api.js';
import {formData,groupRows,metricText,pageSummary,projectedRows} from '../desktop/renderer/src/plugins/team/model.js';
import {parseTeamPlugin,parseTeamRows,queryValues} from '../src/plugins/team/manifest.js';
import type {TeamInput,TeamManifest} from '../src/protocol/team-plugins.js';

const example:TeamManifest=teamPluginGuide.example;
const copy=()=>structuredClone(example);

test('desktop package validation rejects ambiguous JSON, privileged providers, concealed fields and undefined references',()=>{
 const source=JSON.stringify(example);
 assert.deepEqual(parseTeamSource('\x60\x60\x60json\n'+source+'\n\x60\x60\x60','paste'),example);
 for(const bad of ['{"a":1,"a":2}',source+'{}','[{}]',source.replace('"estimate"', '"\\ud800"')])
  assert.throws(()=>parseTeamSource(bad,'team'),/invalid_plugin_json/);
 assert.throws(()=>parseTeamSource('{"manifestVersion":1}','team'),/team_plugin_shortcut/);
 assert.throws(()=>parseTeamSource('{}','rows'),/team_plugin_rows/);
 assert.equal(parseTeamPlugin(example).ok,true);
 for(const patch of [
  {manifestVersion:3},{hostApi:2},{entry:'launch'},{id:'kteam.example'},{name:'ＫＴＥＡＭ'},{name:'官方工具'},
  {version:'2.0.3-dev'},{name:'更多'},{id:'x.__proto__'},{id:'invalid'},{id:'file:///tmp/a'},
  {requestSource:'user'},{provider:{kind:'host',contract:'assistant.brief.v1'}},{provider:{kind:'mcp',contract:'org.tickets.v1',url:'https://invalid.example'}},
  {signature:'official'},{actions:[{id:'go',operation:'query',effect:'write',inputs:[]}]}
 ])assert.equal(parseTeamPlugin({...example,...patch}).ok,false,JSON.stringify(patch));
 const menu=example.contributes.menus[0]!;
 for(const patch of [{slot:'message.menu'},{title:'简 报'},{title:'详\u200b情'},{title:'本体星云'},{icon:'file'},
  {id:'constructor'},{view:'other'},{presentation:'browser'},{pinned:true},{onClick:'call'}]){
  const m=copy();m.contributes.menus[0]={...menu,...patch} as typeof menu;
  assert.equal(parseTeamPlugin(m).ok,false);
 }
 const data=example.contributes.views[1]!;
 for(const patch of [
  {read:'unbound'},{sections:[{kind:'html',text:'text'}]},{columns:[data.columns![0],data.columns![0]]},
  {sections:[{kind:'metric',op:'sum',field:'item',label:'数值'}]},{sections:[{kind:'table',label:'重复列',fields:['item','item']}]},
  {rows:[{step:'a',item:'b',days:2,extra:1}]},{rows:[{step:'a',item:'b',days:'1.5'}]},
  {rows:Array(1001).fill(data.rows![0])},{columns:[]},{sections:[]}
 ]){
  const m=copy();m.contributes.views[1]={...data,...patch} as typeof data;
  assert.equal(parseTeamPlugin(m).ok,false);
 }
 const bad=copy();bad.contributes.menus.push(menu);
 assert.equal(parseTeamPlugin(bad).ok,false);
 const wrong=copy();wrong.contributes.views[0]!.sections=[{kind:'calculation',label:'合计',op:'add',left:'gone',right:'none'}];
 assert.equal(parseTeamPlugin(wrong).ok,false);
});

test('team data is bounded and typed, aggregations follow filters and snapshots only include explicit fields',()=>{
 const data=example.contributes.views[1]!,rows=parseTeamRows(data,data.rows);
 assert.throws(()=>parseTeamRows(data,[{step:'valid',item:'ok',days:1,url:'hidden'}]),/team_plugin_rows/);
 assert.throws(()=>parseTeamRows(data,[{step:'valid',item:'ok',days:Infinity}]),/team_plugin_rows/);
 const filter={text:' 检查 ',group:{key:'step',value:'验收'}};
 const result=projectedRows(rows,filter);
 assert.equal(result.length,1);
 assert.deepEqual(projectedRows(rows,{text:'',sort:{key:'days',descending:false}}),[rows[1],rows[0]]);
 assert.deepEqual(groupRows(rows,{kind:'chart',label:'按工作量',groupBy:'step',field:'days'}),[['开发',4],['验收',2]]);
 const text=pageSummary(data,result,filter,{},new Set(),result[0]);
 assert.match(text,/合计人天　2/);
 assert.match(text,/流程检查/);
 assert.doesNotMatch(text,/页面实现/);
 const ratio={kind:'calculation',label:'分摊',op:'divide',left:'amount',right:'people'} as const;
 assert.equal(metricText(ratio,[],{amount:'3',people:'2'}),'1.5');
 assert.equal(metricText(ratio,[],{amount:'3',people:'0'}),'—');
 const fields:TeamInput[]=[{id:'day',label:'时间',kind:'date',required:true},{id:'num',label:'金额',kind:'number'},
  {id:'status',label:'状态',kind:'select',options:['待处理','已处理']}];
 const values=formData(fields,{day:'2026-12-25',num:'1.5',status:'待处理',extra:'ignored'})!;
 assert.deepEqual(queryValues(fields,values),{day:'2026-12-25',num:1.5,status:'待处理'});
 for(const next of [{},{...values,num:1e19},{...values,num:'3'},{...values,status:'bad'},{...values,day:'2026-02-30'},{...values,botId:'other'}])
  assert.throws(()=>queryValues(fields,next),/team_plugin_fields/);
});

test('a desktop without the independent package handshake cannot install or query',async()=>{
 const api=botPluginAPI(async path=>{
  assert.equal(path,'/v1/handshake');
  return {product:'KTeam',access:'read_write',clientId:'kteam-main',apiVersion:1,schemaVersion:1,
   ownerEpoch:1,instanceId:'1',capabilities:['bot_header_v1']};
 });
 await assert.rejects(api.teamPlugins(),/client_upgrade_required/);
 await assert.rejects(api.previewTeamPlugin({action:'install',source:JSON.stringify(example)}),/client_upgrade_required/);
 await assert.rejects(api.importTeamData({botId:'a',roomId:'r',key:'menu',scope:'s',revision:1,handle:'wrong'}),/bot_plugin_changed/);
});
