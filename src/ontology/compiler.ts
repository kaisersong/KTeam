import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdirSync} from 'node:fs';
import {join} from 'node:path';
import {KTeamError} from '../errors.js';
import {parseDataJson, parseJson} from '../protocol/json.js';
import {boundaryPolicy, checkDimensions, type CompilerAudit, EMBED_DIMENSIONS, EMBED_MODEL} from './boundary.js';
import {answerAggregate, schemaSnapshot} from './sql.js';

const help = `kteam ontology compiler <操作>
  status           探测本机向量模型、重排与维度
  schema           从只读副本提取白名单结构，导出供隔离编译使用的 JSON
  answer --stdin   校验结构化聚合查询并回显 SQL 和参数，claim 与实际结果不符时重答

使用 PGHOST（回环地址或 Unix 套接字）、PGPORT、PGPASSWORD 和宿主 KTEAM_COMPILER_POLICY。
策略 JSON 示例 {"database":"warehouse","user":"reader","tables":[{"schema":"public","table":"items","columns":["id"]}]}
查询 JSON 示例 {"schema":"public","table":"items","aggregate":"count","column":"id","claim":"10"}
`;

// The compiler's prompt and reranking inputs are never routed through user-configured chat providers.
export async function probeCompiler(port:number) {
  if (!Number.isInteger(port) || port<1 || port>65535) throw new KTeamError('compiler_endpoint_denied');
  const probe = async (path:string, data:object)=>{
    const response = await fetch('http://127.0.0.1:'+port+'/v1/'+path,{
      signal:AbortSignal.timeout(10000),redirect:'error',method:'POST',
      headers:{'Content-Type':'application/json','Cache-Control':'no-store'},
      body:JSON.stringify({model:EMBED_MODEL,...data}),
    });
    if (!response.ok) throw new KTeamError('compiler_probe_failed',503);
    return parseDataJson(await response.text(),65536);
  };
  const embedding = await probe('embeddings',{input:['dimension']}) as {data:[{embedding:number[]}]};
  checkDimensions(EMBED_DIMENSIONS,embedding?.data?.[0]?.embedding,[]);
  const rerank = await probe('rerank',{query:'probe',documents:['probe']}) as {results:[{index:number;relevance_score:number}]};
  if (rerank?.results?.[0]?.index!==0 || !Number.isFinite(rerank.results[0].relevance_score))
    throw new KTeamError('compiler_rerank_unavailable',503);
  return {model:EMBED_MODEL,dimensions:EMBED_DIMENSIONS,rerank:'cosine'};
}

export async function runCompiler(args:string[],root:string) {
  if (!args.length || ['-h','--help','help'].includes(args[0]!)) {process.stdout.write(help);return;}
  const operation = args[0];
  if (!(args.length===1 && (operation==='status' || operation==='schema')) &&
      !(args.length===2 && operation==='answer' && args[1]==='--stdin'))
    throw new KTeamError('invalid_arguments');
  mkdirSync(root,{recursive:true,mode:0o700});
  const log = new DatabaseSync(join(root,'ontology-compiler.sqlite'));
  try {
    log.exec(`CREATE TABLE IF NOT EXISTS audit(at INTEGER NOT NULL,event TEXT NOT NULL,detail TEXT NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS one_pass_per_approval ON audit(json_extract(detail,'$.approval'))
        WHERE event='sample_start';
      CREATE TRIGGER IF NOT EXISTS immutable_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT,'append only'); END;
      CREATE TRIGGER IF NOT EXISTS immutable_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT,'append only'); END;`);
    const audit:CompilerAudit = (event,detail)=>{
      // A failed or interrupted sample read also spends the approval, so a retry cannot multiply the quota.
      const inserted = log.prepare('INSERT INTO audit VALUES(?,?,?) ON CONFLICT DO NOTHING')
        .run(Date.now(),event,JSON.stringify(detail));
      if (!inserted.changes) throw new KTeamError('compiler_sampling_already_attempted',409);
    };
    try {
      audit('start',{operation});
      if (operation==='status') {
        const result = await probeCompiler(Number(process.env.KTEAM_COMPILER_EMBED_PORT ?? '8015'));
        audit('status',result);
        process.stdout.write(JSON.stringify(result)+'\n');
        return;
      }
      const policy = boundaryPolicy(parseJson(process.env.KTEAM_COMPILER_POLICY ?? '{}'));
      const connection = {host:process.env.PGHOST ?? '127.0.0.1',port:Number(process.env.PGPORT ?? '5432'),
        password:process.env.PGPASSWORD};
      if (operation==='schema') {
        const result = await schemaSnapshot(connection,policy,audit);
        const snapshot=createHash('sha256').update(JSON.stringify(result)).digest('hex');
        audit('snapshot',{snapshot,version:result.version,fingerprint:result.fingerprint});
        process.stdout.write(JSON.stringify({...result,snapshot})+'\n');
        return;
      }
      let input = '';
      for await (const chunk of process.stdin.setEncoding('utf8')) {
        input += chunk;
        if (Buffer.byteLength(input)>16384) throw new KTeamError('message_too_large');
      }
      const answer = await answerAggregate(connection,policy,parseJson(input),audit);
      process.stdout.write(JSON.stringify(answer)+'\n');
    } catch (error) {
      const code = error instanceof KTeamError?error.code:'compiler_unavailable';
      audit('failure',{operation,code});
      throw new KTeamError(code,error instanceof KTeamError?error.status:503);
    }
  } finally { log.close(); }
}
