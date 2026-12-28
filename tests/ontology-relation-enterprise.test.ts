import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {privateTempDir} from './helpers/private-temp.js';
import {enterpriseReader} from '../src/ontology/relation-enterprise.js';
import {RelationService} from '../src/ontology/relation-service.js';
import {day,sourceIdentity,type Connectors} from '../src/ontology/relation-source.js';
import {wecomTime} from '../src/service/enterprise-read.js';
import type {EnterpriseCliProvider} from '../src/protocol/enterprise-cli.js';
import {ontologyGraph,taggedGraph} from '../desktop/renderer/src/ontology-map.js';

const now=Date.parse('2026-11-17T12:00:00+08:00'),from=now-day+1,at=now-300000;
const sig=new AbortController().signal;
const iso=(ms:number)=>new Date(ms).toISOString();
const meeting='产品交付评审会',body='本周讨论《产品交付评审会》的验收安排';
const providers=['feishu','dingtalk','wecom'] as const;
function harness(){
  const calls:{provider:EnterpriseCliProvider;args:readonly string[]}[]=[];
  const state={broken:false,direct:false,incomplete:false,expired:false,scheduleFailure:false,unknownGroup:false};
  const connector:Connectors={
    dailyYzj:async()=>{throw Error('unexpected_provider');},
    dailyEnterpriseIdentity:async provider=>({openId:'user-'+provider,identityType:'user',connectedAt:iso(now-day),
      checkedAt:iso(now),orgId:'workspace',tokenStatus:state.expired?'expired':'valid'}),
    async dailyEnterpriseRead(provider,args){
      calls.push({provider,args});
      const wecom=provider==='wecom',lark=provider==='feishu';
      const input=wecom?JSON.parse(args.at(-1)!):{};
      const follow=wecom?input.cursor:args.includes('page2');
      const result=(data:unknown)=>lark?{ok:true,data}:wecom?{errcode:0,...data as object}:data;
      const more=(!follow||state.broken);
      const pagination=lark?{has_more:more,page_token:more?'page2':''}:wecom?{has_more:more,next_cursor:more?'page2':''}:
        {complete:!more,hasMore:more,nextPage:more?{pageToken:'page2'}:null};
      if(args[0]==='calendar'||args[0]==='meeting'){
        if(wecom){
          const event={begin_time:wecomTime(at),end_time:wecomTime(now-60000),subject:meeting};
          if(args[0]==='calendar'){
            if(state.scheduleFailure)throw Error('schedule_scope_missing');
            return result({schedule_list:[{...event,schedule_id:'s',meeting:{meeting_id:'m'}},
              {...event,schedule_id:'personal',subject:'买菜'}]});
          }
          return result({created_meetings:[{...event,meeting_id:'m',sub_meeting_id:'sub'}],attended_meetings_count:0,has_more:false});
        }
        if(lark)return result({items:[{start_time:{timestamp:at/1000},end_time:{timestamp:now/1000-60},event_id:'ev',summary:meeting},
          {is_all_day:true},{status:'cancelled'}]});
        return result({result:{events:[{startDateTime:iso(at),endDateTime:iso(now-60000),eventId:'event',summary:meeting}],
          hasMore:!follow,nextCursor:follow?'':'page2'}});
      }
      if(args[1]==='+chat-list'||args[1]==='+chat-list-all'||args[1]==='groups'){
        const key=state.unknownGroup?'--bad':'group-one';
        if(wecom)return result({chats:follow?[{chat_id:key,chat_name:'示例群',last_msg_time:wecomTime(at)}]:[],...pagination});
        if(lark)return result({chats:follow?[{chat_mode:'group',chat_id:key,name:'示例群'}]:[{chat_mode:'p2p',chat_id:'direct'}],...pagination});
        return result({groups:follow?[{openConversationId:key,name:'示例群'}]:[{openConversationId:'direct',conversationType:'direct'}],
          hasMore:more,nextCursor:more?'page2':''});
      }
      if(state.incomplete)return result({messages:[],hasMore:true});
      const group=state.direct?'other-group':'group-one';
      const entry=lark?{chat_id:group,message_id:'m-1',create_time:wecomTime(at).slice(0,16),content:body}:
        wecom?{chat_id:group,send_time:wecomTime(at),userid:'synthetic-user',msg_type:'mixed',mixed:{items:[{text:{content:body}}]}}:
        {openConversationId:group,messageId:'m-1',createAt:at,text:body};
      return result({messages:[entry],...pagination});
    },
  };
  return {calls,state,connector};
}

for(const provider of providers){
  test(provider+' 工作群和会议独立翻页，排除单聊、越界响应和不完整的页',async()=>{
    const {connector,state,calls}=harness();
    const account=await sourceIdentity(connector,provider,sig);
    const reader=enterpriseReader(connector,provider,account,sig);
    const groups=await reader.groups(from,now);
    assert.deepEqual(groups.map(g=>g.id),['group-one']);
    assert.equal(groups[0]!.name,'示例群');
    const messages=await reader.messages(groups[0]!,from,now);
    assert.equal(messages.length,1);
    assert.equal(messages[0]!.text,body);
    assert.equal(messages[0]!.occurredAt,at);
    const {records,partial}=await reader.calendar(from,now);
    assert.equal(records.length,1);
    assert.equal(records[0]!.text,meeting);
    assert.equal(partial,false);
    assert.ok(calls.every(c=>c.provider===provider&&!c.args.includes('direct')));
    assert.ok(calls[1]!.args.join(' ').includes('page2'));
    assert.ok(calls[3]!.args.join(' ').includes('page2'));
    if(provider==='feishu')assert.ok(calls[0]!.args.includes('group')&&calls[0]!.args.includes('user'));
    if(provider==='dingtalk')assert.ok(calls[2]!.args.includes('--open-conversation-id')&&calls[2]!.args.includes('asc'));
    if(provider==='wecom'){
      state.scheduleFailure=true;
      const fallback=await reader.calendar(from,now);
      assert.equal(fallback.partial,true);
      assert.deepEqual(fallback.records,records);
    }
    state.unknownGroup=true;
    await assert.rejects(reader.groups(from,now),/unavailable/);
    state.direct=true;
    await assert.rejects(reader.messages(groups[0]!,from,now),/source_changed/);
    state.direct=false;state.incomplete=true;
    await assert.rejects(reader.messages(groups[0]!,from,now),/unavailable/);
    state.incomplete=false;state.broken=true;
    await assert.rejects(reader.messages(groups[0]!,from,now),/unavailable/);
    state.expired=true;
    await assert.rejects(sourceIdentity(connector,provider,sig),/unavailable/);
  });
}

test('按账号单独授权三种平台，企微群聊限定七日，合并图谱按同一主题关联多种来源',async()=>{
  const root=privateTempDir(join(tmpdir(),'kt-multi-'));
  const {calls,connector,state}=harness();
  const service=new RelationService(root,connector,()=>false,()=>now);
  try{
    state.expired=true;
    await assert.rejects(service.request({operation:'enable',provider:'wecom',revision:0}),/connector_required/);
    assert.equal(calls.length,0);
    state.expired=false;
    for(const provider of providers){
      await service.request({operation:'enable',provider,revision:0});
      await service.settle();
    }
    const {feeds,graph}=await service.request({});
    assert.equal(feeds.length,3);
    for(const feed of feeds){
      assert.equal(feed.issue,undefined);assert.equal(feed.through,now);
      assert.equal(feed.groups,1);assert.equal(feed.messages,1);assert.equal(feed.meetings,1);
    }
    for(const c of calls.filter(c=>c.provider==='wecom'&&c.args[0]==='chat')){
      const input=JSON.parse(c.args.at(-1)!);
      assert.ok(input.begin_time>=wecomTime(now-7*day));
    }
    assert.ok(calls.some(c=>c.provider==='wecom'&&c.args[0]==='meeting'&&JSON.parse(c.args.at(-1)!).begin_time<wecomTime(now-120*day)));
    assert.deepEqual(new Set(graph!.sources.map(source=>source[2])),new Set(['飞书','钉钉','企业微信']));
    assert.equal(graph!.sources.length,6);
    assert.deepEqual(graph!.groupNames,['示例群','示例群','示例群']);
    assert.equal(graph!.topics.filter(term=>term===meeting).length,1);
    const merged=ontologyGraph({topics:[{term:meeting,tags:['项目与交付']}],limited:false},undefined,undefined,graph);
    assert.equal(merged.nodes.filter(n=>n.kind==='topic'&&n.label===meeting).length,1);
    assert.equal(merged.nodes.filter(n=>n.kind==='meeting'&&n.label===meeting).length,3);
    assert.equal(taggedGraph(merged,'项目与交付').nodes.filter(n=>n.kind==='meeting').length,3);
    assert.doesNotMatch(JSON.stringify({feeds,graph}),/group-one|synthetic-user|workspace|page2/);
    state.expired=true;
    assert.deepEqual((await service.request({})).graph?.links,[]);
  }finally{service.close();rmSync(root,{force:true,recursive:true});}
});
