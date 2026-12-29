import {McpServer} from '@modelcontextprotocol/server';
import {serveStdio, StdioServerTransport} from '@modelcontextprotocol/server/stdio';
import {z} from 'zod';
import {KTeamError, record} from '../errors.js';
import {parseDataJson} from '../protocol/json.js';
import {versionHeaders} from '../service/api-version.js';
import {ensurePrivateRoot} from '../service/config.js';
import {localRequest} from '../service/windows-transport.js';
import {ingestSchema} from './relation-mcp.js';

const asOf = z.int().positive().optional().describe('查询生效时间，Unix 毫秒');
const id = z.string().trim().min(1).max(200);
const query = z.string().max(120);
const content = z.string().trim().min(1).max(2000);
const taskId=id.describe('关联任务引用，由 link-work 或承诺查询返回');
const expectedVersion=z.int().positive();
const tools:[string, string, z.ZodObject, boolean][] = [
  ['ontology_search', '搜索授权域内已发布的知识与已定案决策（被替代决策带 superseded 标注；共享知识模式无决策数据）', z.strictObject({query, asOf}), true],
  ['ontology_get_concept', '按 ID 查询正式概念及来源', z.strictObject({id, asOf}), true],
  ['ontology_get_metric', '按 ID 查询已认证的指标口径，可附任务引用（共享知识模式不支持任务引用）', z.strictObject({id, asOf,taskId:taskId.optional()}), true],
  ['ontology_context_pack', '按字节预算或 token 上限（UTF-8 保守估计）组装带出处的正式知识、已定案决策与冲突提示',
    z.strictObject({query, asOf, budget:z.int().min(512).max(32000).optional(),tokenBudget:z.int().min(512).max(32000).optional()}), true],
  // Shared (PostgreSQL) mode serves formal knowledge only; collaboration
  // tools require the local host and fail there with
  // ontology_collab_unavailable_shared.
  ['collab_get_task','按正式知识 id 和任务引用读取当前获准状态（仅本机模式，共享知识模式不可用）',z.strictObject({id,taskId}),true],
  ['collab_list_commitments','按正式知识 id 列出已关联工作的承诺与阻断情况（仅本机模式，共享知识模式不可用）',z.strictObject({id}),true],
  ['collab_propose_decision','按正式知识 id 和版本提议决策，仅保存待审核草稿（仅本机模式，共享知识模式不可用）',
    z.strictObject({id,expectedVersion,proposal:content}),false],
  ['collab_report_deviation','按知识 id 与任务引用报告偏差，仅保存待审核草稿（仅本机模式，共享知识模式不可用）',
    z.strictObject({id,expectedVersion,taskId,taskVersion:id,impact:content,remedy:content}),false],
  ['ontology_propose_page', '提交待审核的知识建议', z.strictObject({term:z.string().trim().min(1).max(80), definition:content}), false],
  ['ontology_submit_feedback', '对正式知识提交反馈（共享知识模式不支持任务引用）', z.strictObject({id, comment:content,taskId:taskId.optional()}), false],
];

const maxResponse = 2 * 1024 * 1024;

function request(root:string, token:string, tool:string, input:unknown, signal:AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    const req = localRequest(root, {
      method:'POST', path:'/v1/ontology/tools', signal:AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      headers:{...versionHeaders(), authorization:'Ontology ' + token, 'content-type':'application/json'},
    }, res => {
      const chunks:Buffer[] = [];
      let size = 0;
      res.on('error', reject);
      res.on('data', (chunk:Buffer) => {
        size += chunk.length;
        if (size > maxResponse) return res.destroy(new KTeamError('ontology_response_too_large'));
        chunks.push(chunk);
      });
      res.on('end', () => {
        try {
          // Never relay raw host errors, transport details or credentials to the caller.
          if (res.statusCode === 401 || res.statusCode === 403) throw new KTeamError('ontology_access_denied');
          if (res.statusCode === 404) throw new KTeamError('ontology_not_found');
          if (res.statusCode === 400) throw new KTeamError('ontology_invalid_input');
          if (res.statusCode === 409) throw new KTeamError('ontology_conflict');
          const value = record(parseDataJson(Buffer.concat(chunks).toString('utf8'), maxResponse));
          if (res.statusCode !== 200 || value.ok !== true || !Object.hasOwn(value, 'result')) throw new Error();
          resolve(JSON.stringify(value.result));
        } catch (error) { reject(error); }
      });
    });
    req.on('error', reject);
    req.end(JSON.stringify({tool, input}));
  });
}

export async function serveOntology(root:string,source=false):Promise<void> {
  const token = source?process.env.KTEAM_ONTOLOGY_SOURCE_TOKEN:process.env.KTEAM_ONTOLOGY_TOKEN;
  if (!token || !/^[0-9a-f]{64}$/.test(token)) throw new KTeamError('ontology_token_required', 401);
  ensurePrivateRoot(root);
  serveStdio(() => {
    const server = new McpServer({name:source?'kteam-ontology-source':'kteam-ontology', version:'1.0.0'});
    const visible:typeof tools=source?[
      ['ontology_ingest','向该来源增量提交群消息、会议或文档，由小 K 提取候选关系。每批最多 30 条、15000 字节 JSON。版本递增，重复版本须内容相同。removed=true 撤回。',ingestSchema,false],
    ]:tools;
    for (const [name, description, inputSchema, readOnlyHint] of visible) {
      server.registerTool(name, {
        description, inputSchema, annotations:{readOnlyHint, destructiveHint:source, openWorldHint:false},
      }, async (input, {mcpReq}) => {
        try {
          const text = await request(root, token, name, input, mcpReq.signal);
          return {content:[{type:'text', text}]};
        } catch (error) {
          const text = error instanceof KTeamError && error.code.startsWith('ontology_')
            ? error.code : readOnlyHint ? 'ontology_unavailable' : 'ontology_operation_unknown';
          return {isError:true, content:[{type:'text', text}]};
        }
      });
    }
    return server;
  }, {transport:new StdioServerTransport(process.stdin, process.stdout, {maxBufferSize:256 * 1024})});
}
