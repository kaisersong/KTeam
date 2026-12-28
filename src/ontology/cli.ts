import {KTeamError, record} from '../errors.js';
import {parseJson} from '../protocol/json.js';
import {hostRequest} from '../service/client.js';

const help = `kteam ontology <操作> [业务域] [--stdin]
  home                            知识本体，自动归类，可传 query、tag、view 和 offset
  relations                       查看授权来源、同步进度与统计
  relations --stdin               读取关系图或控制同步，传 operation 和对应版本
  source-grant --stdin            传 {"label":"数据源名称"}，创建独立的 MCP 写入凭据，仅返回一次
  source-mcp                      使用 KTEAM_ONTOLOGY_SOURCE_TOKEN 启动 stdio 服务，只提供 ontology_ingest
                                  用 relations --stdin 传 operation=revoke、id 和 revision 撤销来源
  domains                         列出本机业务域
  create sales                    创建业务域（小写字母、数字和连字符）
  list sales                      查看候选、审核队列和当前口径
  document sales --stdin          从文档提取候选，传 sourceId 和 text
  groups sales                    查看可选的多人工作群
  scan sales --stdin              按 from、to、groupIds 和 meetings 读取云之家
  timeline sales --stdin          按预览返回的 previewId 和 term 读取未认证的证据时间线
  ask sales --stdin               传 previewId、question，可选 term。将相关证据送到小K绑定的模型
  clear sales --stdin             传 previewId 清除本次预览
  postgres help                   PostgreSQL 租户库、权限、导入和事件回放
  compiler help                   本地编译检查、只读结构和指标问答
  ossie-zip sales --stdin         从标准输入读取三件套 ZIP，仅生成候选
                                  如需关联本机采集，KTEAM_ONTOLOGY_SNAPSHOT 传 schema 返回的 snapshot
  import-review sales             查看导入来源和冲突队列，可传 conflictsOnly 和 offset
  ossie sales --stdin             导入 semantic_model、ontology、mapping 三个 YAML 字符串
  draft sales --stdin             传 term、kind、definition，可附 evidence 和 metric
  submit sales --stdin            提交审核，传 id 和 revision
  publish sales --stdin           发布，另传 reason，指标须有 validFrom 和 validUntil
  reject|deprecate sales --stdin  驳回或停用，传 id、revision 和 reason
  search|context sales --stdin    正式知识查询，传 query，可按 asOf 毫秒查询
  trace sales --stdin             按 id 查看来源、版本和审核记录
  work sales                      查看当前工作，传 id 可筛选已关联的定义
  link-work sales --stdin         按 id、知识 expectedVersion、roomId、workId 和工作 version 关联口径
  link-definition sales --stdin   按 id、expectedVersion、target、targetVersion 和 relation 关联已审核对象
  graph sales --stdin             按知识 id、可选 asOf 查看口径、依据、承诺和引用关系
  collab-inbox sales              查看决策、偏差草案及违约提醒
  collab-review sales --stdin     传 id、revision、reason、status（决策 proposed 再 decided，偏差 recorded），可传 replaces
  audit sales                     最近的操作记录与反馈
  grant sales --stdin             传 propose 布尔值，collab 可选且默认关闭，仅返回一次令牌
  revoke sales --stdin            按授权 id 撤销
  mcp                             以 KTEAM_ONTOLOGY_TOKEN 启动独立 stdio 服务

--stdin 从标准输入读取 JSON 对象，无须传入操作名或业务域。
例  echo '{"query":"活跃客户","budget":4096}' | kteam ontology context sales --stdin
`;

export async function ontologyCli(root:string, args:string[]) {
  const [action,scope,option] = args;
  const personal=action==='home'||action==='relations'||action==='source-grant';
  const domain=personal?undefined:scope;
  const mode=personal?scope:option;
  if (!action || ['help','-h','--help'].includes(action)) { process.stdout.write(help); return; }
  if (action==='postgres') {
    const {runOntologyPostgres}=await import('./postgres.js');
    return runOntologyPostgres(args.slice(1));
  }
  if (action==='compiler') {
    const {runCompiler}=await import('./compiler.js');
    return runCompiler(args.slice(1),root);
  }
  if ((action==='mcp'||action==='source-mcp') && args.length===1) {
    const {serveOntology} = await import('./mcp.js');
    return serveOntology(root,action==='source-mcp');
  }
  if (args.length>3 || (mode!==undefined && mode!=='--stdin') || (personal?args.length>2:action==='domains'?!!domain:!domain))
    throw new KTeamError('invalid_arguments');
  let input:Record<string,unknown> = {};
  if (action==='ossie-zip') {
    if (!domain || mode!=='--stdin') throw new KTeamError('invalid_arguments');
    const chunks:Buffer[]=[];
    let length=0;
    for await (const chunk of process.stdin) {
      length+=chunk.length;
      if (length>180000) throw new KTeamError('message_too_large');
      chunks.push(chunk);
    }
    input.archive=Buffer.concat(chunks).toString('base64');
    if (process.env.KTEAM_ONTOLOGY_SNAPSHOT) input.snapshot=process.env.KTEAM_ONTOLOGY_SNAPSHOT;
  } else if (mode==='--stdin') {
    let data = '';
    for await (const chunk of process.stdin.setEncoding('utf8')) {
      data += chunk;
      if (Buffer.byteLength(data)>262144) throw new KTeamError('message_too_large');
    }
    input = record(parseJson(data));
    if ('action' in input || 'domain' in input) throw new KTeamError('invalid_arguments');
  }
  if(action==='relations'&&mode===undefined)input.operation='status';
  const result = await hostRequest(root,'kteam-main','/v1/ontology',{action,domain,...input});
  process.stdout.write(JSON.stringify(result.result,null,2)+'\n');
}
