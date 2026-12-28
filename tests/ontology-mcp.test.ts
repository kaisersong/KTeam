import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {Client} from '@modelcontextprotocol/client';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';
import {createDesktopAPI, dispatchDesktop} from '../desktop/semantic-api.js';
import {record, text} from '../src/errors.js';
import {initConfig} from '../src/service/config.js';
import {hostRequest} from '../src/service/client.js';
import {startHost} from '../src/service/server.js';
import {realUpstreams} from './helpers/real-upstreams.js';

async function connect(root:string, token:string) {
  const transport = new StdioClientTransport({
    command:process.execPath, cwd:root,
    args:['--preserve-symlinks', fileURLToPath(new URL('../src/cli.js', import.meta.url)), 'ontology', 'mcp'],
    env:{KTEAM_DATA_DIR:root, KTEAM_ONTOLOGY_TOKEN:token}, stderr:'pipe',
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
    for(const action of ['home','home-map','home-scan']){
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
