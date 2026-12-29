import {createHash} from 'node:crypto';
import {Client} from 'pg';
import {contextPack,normalize,timestamp} from './context.js';
import {entityKey} from './mentions.js';
import type {PackItem} from './types.js';
import {KTeamError,fields,record,text} from '../errors.js';
import {parseDataJson} from '../protocol/json.js';
import {ontologySchema} from './postgres-schema.js';

const gateway = 'kteam_ontology.invoke(text,text,text,text,jsonb)';
const api = 'kteam_ontology.api_version()';
const protocol = 1;
const invalid = () => new KTeamError('ontology_invalid_input');
const denied = () => new KTeamError('ontology_access_denied',403);

// Provision with a schema owner, then always use a separate restricted login.
// The owner is never required at request time.
export async function installOntology(client:Client,login:string) {
  if (!/^[a-z][a-z0-9_]{0,62}$/.test(login)) throw invalid();
  await client.query('BEGIN');
  try {
    const role=await client.query(`SELECT oid FROM pg_roles r WHERE rolname=$1 AND rolcanlogin AND NOT
      (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls
        OR pg_has_role(oid,current_user,'MEMBER')
        OR EXISTS(SELECT FROM pg_auth_members WHERE member=r.oid))`,[login]);
    if (!role.rowCount) throw denied();
    await client.query(ontologySchema);
    await client.query(`CREATE FUNCTION ${api} RETURNS int LANGUAGE sql IMMUTABLE AS 'SELECT ${protocol}';
      REVOKE ALL ON FUNCTION ${api} FROM PUBLIC;
      GRANT USAGE ON SCHEMA kteam_ontology TO "${login}";
      GRANT EXECUTE ON FUNCTION ${api},${gateway} TO "${login}"`);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

export async function bootstrapTenant(client:Client,tenant:string,domain:string) {
  const {rows}=await client.query('SELECT kteam_ontology.bootstrap($1,$2) AS value',[tenant,domain]);
  return record(rows[0]?.value);
}

const fingerprint = (data:unknown[])=>createHash('sha256').update(JSON.stringify(data)).digest('hex');
function proposal(input:unknown) {
  const item=record(input);
  const term=text(item.term,'term',160).normalize('NFKC').trim();
  const primary=text(item.source,'source',24);
  const cloudSource=Array.isArray(item.sources) && item.sources.find(k=>k==='message'||k==='meeting');
  const source=cloudSource || primary;
  const kind=text(item.kind,'kind',32);
  const id=text(item.id,'id');
  const sourceId=text(item.sourceId,'sourceId',2048);
  const version=text(item.version,'version',2048);
  const confidence=item.confidence;
  if (typeof confidence!=='number' || !(confidence>=0 && confidence<=1)) throw invalid();
  // No remote conversation text, title, account, external ID or sample value.
  // A new authorized retrieval is required to resolve an opaque reference.
  const cloud=source==='message'||source==='meeting';
  const definition=!cloud && (source==='document'||source==='ossie') && !item.conflict &&
    item.relation==='defines' && item.suggestion!==undefined ? text(item.suggestion,'suggestion',2000) : undefined;
  const hash=fingerprint([source,sourceId,version,kind,cloud?id:term,definition]);
  return {source,kind,confidence,slug:cloud?hash:term,matchKey:cloud?hash:entityKey(term),fingerprint:hash,definition};
}

export async function postgresOntology(client:Client,token:string,tenant:string,domain:string,operation:string,input:Record<string,unknown>={}) {
  if (!/^[0-9a-f]{64}$/.test(token)) throw denied();
  const check=await client.query(`SELECT ${api} AS version,
    has_table_privilege(current_user,'kteam_ontology.events','SELECT,INSERT,UPDATE,DELETE,TRUNCATE') AS elevated`);
  if (check.rows[0]?.version!==protocol || check.rows[0]?.elevated!==false) throw denied();
  let payload=input;
  if (operation==='ingest') {
    if (!Array.isArray(input.candidates)) throw invalid();
    payload={candidates:input.candidates.map(proposal)};
  }
  const get=operation==='ontology_get_metric' || operation==='ontology_get_concept';
  const search=operation==='ontology_search' || operation==='search';
  const pack=['context','answer_context','ontology_context_pack'].includes(operation);
  let requestedKey:string|undefined;
  if (operation==='rename') payload={...input,matchKey:entityKey(text(input.slug,'slug',160))};
  if (operation==='ontology_propose_page') payload={...input,matchKey:entityKey(text(input.term,'term',80))};
  if (search || pack) {
    fields(input,['query','asOf','recordedAt',...(pack?['budget','tokenBudget']:[])]);
    if (typeof input.query!=='string' || input.query.length>(operation==='answer_context'?160:120)) throw invalid();
    const asOf=input.asOf===undefined?undefined:timestamp(input.asOf);
    const recordedAt=typeof input.recordedAt==='number'?new Date(timestamp(input.recordedAt)).toISOString():input.recordedAt;
    requestedKey=entityKey(input.query);
    // A private timeline title is only used for equality. Do not transmit it to
    // the database as a search query or a logged bind parameter.
    payload=operation==='answer_context'
      ? {matchDigest:createHash('sha256').update(requestedKey).digest('hex')}
      : {query:normalize(input.query),matchKey:requestedKey,asOf,recordedAt};
  }
  const {rows}=await client.query('SELECT kteam_ontology.invoke($1,$2,$3,$4,$5) AS response',
    [token,tenant,domain,operation,JSON.stringify(payload)]);
  const response=record(rows[0]?.response);
  if (response.error==='conflict') throw new KTeamError('ontology_revision_conflict',409);
  if (response.error==='invalid') throw invalid();
  if (!Object.hasOwn(response,'result')) throw denied();
  if (search || pack || get) {
    const hostSearch=operation==='search';
    if (!Array.isArray(response.result) || response.result.length>500) throw new KTeamError('ontology_query_too_broad',409);
    const items:PackItem[]=response.result.map(row=>({
      id:row.id,term:row.slug,kind:row.kind,status:row.status,definition:row.definition??row.slug,
      metric:row.metric??undefined,confidence:row.confidence,version:row.revision,
      recordedAt:Date.parse(row.recordedAt),validFrom:row.validFrom,validUntil:row.validUntil??undefined,
      source:{approval:row.id+'#'+row.approvedRevision,steward:row.approvedBy,
        policyVersion:row.source==='ossie'?'import-structure-v1':'review-v1'},
      stale:false,conflict:false,
    }));
    if (get && (items.length!==1 || (items[0]!.kind==='Metric')!==(operation==='ontology_get_metric')))
      throw new KTeamError('ontology_not_found',404);
    if (operation==='answer_context' && items.some(i=>entityKey(i.term)!==requestedKey)) throw denied();
    for (const item of items) item.conflict=items.some(other=>other.id!==item.id &&
      entityKey(other.term)===entityKey(item.term) && other.kind===item.kind &&
      (other.definition!==item.definition || JSON.stringify(other.metric)!==JSON.stringify(item.metric)));
    items.sort((a,b)=>Number(entityKey(b.term)===requestedKey)-Number(entityKey(a.term)===requestedKey) ||
      b.recordedAt-a.recordedAt);
    if (hostSearch) return {items,total:response.result[0]?.total??items.length};
    if (!pack) return {items:items.slice(0,50),total:items.length};
    return contextPack(items,input.budget,input.tokenBudget);
  }
  return response.result;
}

const help=`kteam ontology postgres <操作> <租户> <业务域> [--stdin]
设置 PGHOST、PGUSER 和 PGDATABASE。仅支持本机 Unix 套接字或校验证书的 TLS 连接。
  install               库所有者执行一次，无须租户和业务域。KTEAM_ONTOLOGY_PG_ROLE 指向已创建的独立低权限登录角色
  bootstrap             库所有者创建租户，返回一次性显示的租户管理令牌
其他操作用上述低权限角色连接，将令牌放入 KTEAM_ONTOLOGY_PG_TOKEN。
  ingest                从标准输入接收 scan、document 等返回的 candidates，仅保留候选元数据，群消息和会议只留匿名引用
  grant                 传 role、level，可选 expiresAt（Unix 毫秒，到期自动失效）。viewer 只读 0，agent / editor 最高提议 1，domain_steward 最高发布 2
  revoke                传 capability 吊销令牌
  consent               传 id、revision、principal 和 allowed 控制正式知识可见性
  context               传 query，可选 tokenBudget。只返回当前获授权的有效正式知识与冲突提示
  search                按 query 搜索获授权的正式知识，最多 500 条
  list / get            按权限查询，可传 asOf 毫秒和 recordedAt 时间戳。get 需 id
  draft / review        传 id、revision 推进草稿，指标起草时附 metric。外部会话引用不能直接晋升
  publish / certify     传 id、revision，指标认证还需 validFrom、validUntil 毫秒
  deprecate / rename    传 id、revision，改名另传 slug
  link / redirect       传 id、revision、target、targetRevision，关联另传 relation
  trace                 负责人和管理员按 id 核对关系及重定向
  audit / rebuild       管理员查看审计或从不可变事件重建本域投影
除 ingest 自动读取标准输入外，传参时使用 --stdin，输入 JSON 对象。
主机共享模式同时设置 KTEAM_ONTOLOGY_PG_TENANT、KTEAM_ONTOLOGY_PG_DOMAIN、KTEAM_ONTOLOGY_PG_TOKEN
和上述低权限连接。主机预览需要提议权限，智能体另配本域的 Agent 令牌。共享模式只提供正式知识：
不读取本机发布库和协作授权，collab_* 协作工具与任务引用在共享模式不可用（返回
ontology_collab_unavailable_shared），已定案决策也不在共享库中。
`;

export async function runOntologyPostgres(args:string[]) {
  const [op,tenant,domain,mode]=args;
  if (!op || ['help','-h','--help'].includes(op)) { process.stdout.write(help); return; }
  const env=process.env;
  if (!env.PGHOST || !env.PGUSER || !env.PGDATABASE) throw new KTeamError('ontology_postgres_config_required');
  const socket=env.PGHOST.startsWith('/');
  if (!socket && env.PGSSLMODE!=='verify-full') throw new KTeamError('ontology_postgres_tls_required');
  if (op==='install' ? args.length!==1 : !tenant || !domain || args.length>4 || (mode!==undefined && mode!=='--stdin')) throw invalid();
  let input:Record<string,unknown>={};
  if (mode || op==='ingest') {
    const limit=4*1024*1024;
    let body='';
    for await (const chunk of process.stdin.setEncoding('utf8')) {
      body+=chunk;
      if (Buffer.byteLength(body)>limit) throw new KTeamError('message_too_large');
    }
    input=record(parseDataJson(body,limit));
  }
  const client=new Client({ssl:socket?false:{rejectUnauthorized:true},connectionTimeoutMillis:5000,statement_timeout:30000});
  try {
    await client.connect();
    let result:unknown;
    if (op==='install') {
      await installOntology(client,env.KTEAM_ONTOLOGY_PG_ROLE??'');
      result={installed:true};
    } else if (op==='bootstrap') result=await bootstrapTenant(client,tenant!,domain!);
    else result=await postgresOntology(client,env.KTEAM_ONTOLOGY_PG_TOKEN??'',tenant!,domain!,op,input);
    process.stdout.write(JSON.stringify(result)+'\n');
  } catch(error) {
    if (error instanceof KTeamError) throw error;
    // The server may have committed. Never retry or print a DSN, SQL or a token.
    throw new KTeamError('ontology_postgres_operation_unknown',503);
  } finally {
    await client.end();
  }
}
