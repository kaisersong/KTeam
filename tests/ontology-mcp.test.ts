import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {existsSync,readFileSync,statSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/client';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';
import {createDesktopAPI, dispatchDesktop} from '../desktop/semantic-api.js';
import {record, text} from '../src/errors.js';
import {initConfig} from '../src/service/config.js';
import {hostRequest} from '../src/service/client.js';
import {startHost} from '../src/service/server.js';
import {realUpstreams} from './helpers/real-upstreams.js';
import {writeSourceConfig} from '../desktop/ontology-source-config.js';
import type {RelationResponse} from '../src/ontology/relation-types.js';

async function connect(root:string, token:string,source=false) {
  const transport = new StdioClientTransport({
    command:process.execPath, cwd:root,
    args:['--preserve-symlinks', fileURLToPath(new URL('../src/cli.js', import.meta.url)), 'ontology', source?'source-mcp':'mcp'],
    env:{KTEAM_DATA_DIR:root, [source?'KTEAM_ONTOLOGY_SOURCE_TOKEN':'KTEAM_ONTOLOGY_TOKEN']:token}, stderr:'pipe',
  });
  const client = new Client({name:'ontology-test', version:'1.0.0'});
  try {
    await client.connect(transport);
    return client;
  } catch (error) {
    await transport.close();
    throw error;
  }
}

test('本体 MCP 通过独立令牌只读正式知识，提案须显式授权，撤销后原连接立即失效', async () => {
  const fixture = await realUpstreams();
  const root = join(fixture.root, 'client');
  const upstream = fixture.upstream.options;
  const clients:Client[] = [];
  let host:Awaited<ReturnType<typeof startHost>>|undefined;
  try {
    initConfig(root, {version:1, brokerUrl:upstream.brokerUrl, kswarmUrl:upstream.kswarmUrl});
    host = await startHost({root, upstream});
    const desktop = createDesktopAPI((route, input) => hostRequest(root, 'kteam-main', route, input));
    for (const action of ['grant','revoke','document','ossie','scan']) {
      await assert.rejects(dispatchDesktop(desktop, 'changeOntology', [{action, domain:'sales'}]), /desktop_method_forbidden/);
    }
    const admin = async (action:string, params:Record<string,unknown> = {}) =>
      (await hostRequest(root, 'kteam-main', '/v1/ontology', {domain:'sales', action, ...params})).result;
    await desktop.changeOntology({action:'create', domain:'sales'});
    assert.deepEqual(await desktop.ontologyDomains(), {domains:['sales']});
    await assert.rejects(connect(root, 'invalid'));
    const grant = async (propose:boolean,collab=false) => {
      const {id, token} = record(await admin('grant', {propose,collab}));
      const client = await connect(root, text(token, 'token'));
      clients.push(client);
      const call = (name:string, args:Record<string,unknown>) => client.callTool({name, arguments:args});
      return {id, client, call};
    };
    const reader = await grant(false);
    for(const action of ['home','home-map','home-scan','relations','source-grant']){
      await assert.rejects(hostRequest(root,'kteam-companion','/v1/ontology',{action}),/user_action_required/);
    }
    const personal=record(await dispatchDesktop(desktop,'ontologyHome',[{domain:'sales',action:'grant',propose:true}]));
    assert.notEqual(personal.domain,'sales');
    assert.deepEqual(personal.entries,[]);
    assert.deepEqual(await dispatchDesktop(desktop,'ontologyMap',[]),{topics:[],limited:false});
    await assert.rejects(desktop.previewOntology({domain:'sales',from:'2026-11-01',to:'2026-11-02',groupIds:[],meetings:true}),/access_denied/);
    const tools = (await reader.client.listTools()).tools;
    assert.deepEqual(tools.map(tool => tool.name).sort(), [
      'collab_get_task','collab_list_commitments','collab_propose_decision','collab_report_deviation',
      'ontology_context_pack', 'ontology_get_concept', 'ontology_get_metric',
      'ontology_propose_page', 'ontology_search', 'ontology_submit_feedback',
    ]);
    assert.ok(tools.every(tool => tool.inputSchema.additionalProperties === false));
    const proposal = {term:'结算周期', definition:'验收后七天'};
    const denied = await reader.call('ontology_propose_page', proposal);
    assert.equal(denied.isError, true);
    assert.deepEqual(denied.content, [{type:'text', text:'ontology_access_denied'}]);

    const writer = await grant(true);
    assert.equal((await writer.call('ontology_propose_page', {...proposal, domain:'other'})).isError, true);
    assert.equal((await writer.call('ontology_context_pack', {query:'', budget:511})).isError, true);
    assert.deepEqual(record(await admin('list')).items, []);
    assert.ok(!(await writer.call('ontology_propose_page', proposal)).isError);
    const drafts = record(await admin('list')).items;
    assert.ok(Array.isArray(drafts) && drafts.length === 1);
    const search = await reader.call('ontology_search', {query:proposal.term});
    assert.ok(!search.isError);
    const result = search.content[0];
    assert.ok(result?.type === 'text');
    assert.deepEqual(JSON.parse(result.text).items, []);
    const pack = await writer.call('ontology_context_pack', {query:proposal.term, budget:1024});
    assert.ok(!pack.isError);
    assert.doesNotMatch(JSON.stringify(pack.content), /验收后七天/);

    const draft = record(drafts[0]);
    const id = text(draft.id, 'id');
    await desktop.changeOntology({action:'submit', domain:'sales', id, revision:1});
    await assert.rejects(desktop.changeOntology({action:'publish', domain:'sales', id, revision:1, reason:'重复点击'}), /ontology_revision_conflict/);
    await desktop.changeOntology({action:'publish', domain:'sales', id, revision:2, reason:'根据验收规则确认'});
    const approved = (await desktop.ontologyList({domain:'sales'})).current[0];
    const home=record(await desktop.ontologyHome({tag:'财务与经营'}));
    assert.deepEqual(home.counts,{all:1,current:1,evidence:0,pending:0,history:0});
    assert.deepEqual(await desktop.ontologyMap(),{topics:[{term:proposal.term,tags:['财务与经营','项目与交付']}],limited:false});
    assert.equal(approved.version, 1);
    const concept = await reader.call('ontology_get_concept', {id:approved.id});
    assert.ok(!concept.isError);
    assert.match(JSON.stringify(concept.content), /验收后七天/);
    assert.ok((await reader.call('ontology_get_metric', {id:approved.id})).isError);
    const feedback = {id:approved.id, comment:'请明确节假日是否顺延'};
    assert.ok((await reader.call('ontology_submit_feedback', feedback)).isError);
    assert.ok(!(await writer.call('ontology_submit_feedback', feedback)).isError);

    const query={id:approved.id};
    const draftDecision={...query,expectedVersion:1,proposal:'讨论修改范围'};
    const task={...query,taskId:'unlinked'};
    const report={...task,taskVersion:'1',expectedVersion:1,impact:'估算偏差',remedy:'核实来源'};
    assert.ok((await writer.call('collab_list_commitments',query)).isError);
    assert.ok((await writer.call('collab_propose_decision',draftDecision)).isError);
    const scopedReader=await grant(false,true);
    const contributor=await grant(true,true);
    assert.ok(!(await scopedReader.call('collab_list_commitments',query)).isError);
    assert.ok((await scopedReader.call('collab_propose_decision',draftDecision)).isError);
    assert.ok((await contributor.call('collab_get_task',task)).isError);
    assert.ok((await contributor.call('collab_report_deviation',report)).isError);
    assert.ok((await contributor.call('collab_propose_decision',{...draftDecision,status:'decided'})).isError);
    const candidate=await contributor.call('collab_propose_decision',draftDecision);
    assert.ok(!candidate.isError);
    assert.deepEqual(candidate.content,(await contributor.call('collab_propose_decision',draftDecision)).content);
    assert.equal((await admin('collab-inbox') as any).items.length,1);
    assert.doesNotMatch(JSON.stringify(await reader.call('ontology_get_concept',query)),/讨论修改范围/);
    await admin('revoke',{id:contributor.id});
    assert.ok((await contributor.call('collab_list_commitments',query)).isError);
    await admin('revoke', {id:writer.id});
    for (const response of [await writer.call('ontology_search', {query:''}), await writer.call('ontology_propose_page', proposal)]) {
      assert.equal(response.isError, true);
      assert.deepEqual(response.content, [{type:'text', text:'ontology_access_denied'}]);
    }
    assert.ok(!(await reader.call('ontology_search', {query:''})).isError);
  } finally {
    await Promise.allSettled(clients.map(client => client.close()));
    await host?.close();
    await fixture.close();
  }
});

test('数据源 MCP 只接收所属记录，导出独立配置，支持幂等、撤回、重启、拒绝越权和即时撤销',async()=>{
  const fixture=await realUpstreams();
  const root=join(fixture.root,'client'),upstream=fixture.upstream.options;
  let host:Awaited<ReturnType<typeof startHost>>|undefined;
  const clients:Client[]=[];
  try{
    initConfig(root,{version:1,brokerUrl:upstream.brokerUrl,kswarmUrl:upstream.kswarmUrl});
    host=await startHost({root,upstream});
    const desktop=createDesktopAPI((route,input)=>hostRequest(root,'kteam-main',route,input));
    const read=async()=>await desktop.ontologyRelations({}) as RelationResponse;
    const admin=async(params:Record<string,unknown>)=>(await hostRequest(root,'kteam-main','/v1/ontology',params)).result;
    const path=join(root,'writer.json');
    await assert.rejects(admin({action:'source-grant',label:'a',domain:'other'}),/access_denied/);
    await assert.rejects(admin({action:'relations',operation:'read',account:'injected'}),/unknown_field/);
    await assert.rejects(dispatchDesktop(desktop,'changeOntology',[{action:'source-grant',label:'a'}]),/forbidden/);
    assert.deepEqual(await writeSourceConfig(root,path,'外部资料',process.execPath,root),{created:true});
    const cfg=JSON.parse(readFileSync(path,'utf8'));
    const conf=record(Object.values(cfg.mcpServers)[0]),env=record(conf.env);
    assert.deepEqual(conf.args,[join(root,'app.asar.unpacked','build','ontology-source.cjs')]);
    if(process.platform!=='win32')assert.equal(statSync(path).mode&0o777,0o600);
    const token=text(env.KTEAM_ONTOLOGY_SOURCE_TOKEN,'token');
    await assert.rejects(writeSourceConfig(root,path,'其他',process.execPath,root),/file_exists/);
    const failedPath=join(root,'conflict.json');
    await assert.rejects(writeSourceConfig(root,failedPath,'外部资料',process.execPath,root),/revision_conflict/);
    assert.equal(existsSync(failedPath),false);
    const client=await connect(root,token,true);
    clients.push(client);
    const {tools}=await client.listTools();
    assert.deepEqual(tools.map(t=>t.name),['ontology_ingest']);
    assert.equal(tools[0]!.inputSchema.additionalProperties,false);
    const write=(client:Client,...records:unknown[])=>client.callTool({name:'ontology_ingest',arguments:{records}});
    const doc={id:'customer-doc',version:1,kind:'document',occurredAt:Date.now()-60000,title:'账期规则',text:'《账期规则》新增收款方式。内部说明不回传。'};
    const receipt=async(p:ReturnType<typeof write>)=>{
      const result=await p,block=result.content[0];
      assert.ok(!result.isError&&block?.type==='text');
      return JSON.parse(block.text);
    };
    const cross=await connect(root,token);
    clients.push(cross);
    assert.equal((await cross.callTool({name:'ontology_search',arguments:{query:''}})).isError,true);
    await admin({action:'create',domain:'test'});
    const grant=record(await admin({action:'grant',domain:'test',propose:true,collab:false}));
    const reader=await connect(root,text(grant.token,'token'),true);
    clients.push(reader);
    assert.equal((await write(reader,doc)).isError,true);
    for(const invalid of [{...doc,owner:'personal'},{...doc,removed:true},{...doc,occurredAt:Date.now()+600000},
      {...doc,version:0},{...doc,relation:'decision_hint'}])assert.equal((await write(client,invalid)).isError,true);
    assert.equal((await write(client,doc,doc)).isError,true);
    assert.deepEqual(await receipt(write(client,doc)),{accepted:1,affected:1,duplicates:0});
    const first=await read();
    assert.equal(first.feeds.length,1);
    assert.equal(first.feeds[0]!.documents,1);
    assert.ok(first.graph!.topics.includes(doc.title));
    assert.equal(JSON.stringify(first).includes(token),false);
    assert.doesNotMatch(JSON.stringify(first),/customer-doc|内部说明|token|account/);
    assert.deepEqual(await receipt(write(client,doc)),{accepted:1,affected:0,duplicates:1});
    assert.equal((await read()).version,first.version);
    assert.equal((await write(client,{...doc,id:'transaction'},{...doc,text:'不能覆盖'})).isError,true);
    assert.equal((await read()).feeds[0]!.documents,1);
    assert.equal((await write(client,...Array.from({length:6},(_,n)=>({...doc,id:'large-'+n,text:'A'.repeat(2800)})))).isError,true);
    const next=record(await admin({action:'source-grant',label:'第二来源'}));
    const other=await connect(root,text(next.token,'token'),true);
    clients.push(other);
    assert.equal((await receipt(write(other,{...doc,title:'第二个主题',text:'第二份资料'}))).affected,1);
    assert.equal((await read()).graph!.sources.length,2);
    await host.close();
    host=await startHost({root,upstream});
    assert.equal((await read()).graph!.sources.length,2);
    const {id,kind,occurredAt}=doc;
    assert.equal((await receipt(write(client,{id,kind,occurredAt,removed:true,version:2}))).affected,1);
    assert.equal((await write(client,doc)).isError,true);
    assert.deepEqual((await read()).graph!.topics,['第二个主题']);
    assert.equal((await receipt(write(client,{...doc,version:3}))).affected,1);
    const origin=first.feeds[0]!;
    await assert.rejects(desktop.ontologyRelations({operation:'revoke',id:origin.id,revision:0}),/conflict/);
    await desktop.ontologyRelations({operation:'revoke',id:origin.id,revision:origin.revision});
    assert.equal((await write(client,{...doc,version:4})).isError,true);
    assert.deepEqual((await read()).graph!.topics,['第二个主题']);
    assert.deepEqual(record(await desktop.ontologyHome({})).entries,[]);
  }finally{
    await Promise.allSettled(clients.map(c=>c.close()));
    await host?.close();
    await fixture.close();
  }
});
