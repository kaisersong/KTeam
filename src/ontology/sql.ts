import {Client, type ClientConfig} from 'pg';
import {z} from 'zod';
import {KTeamError} from '../errors.js';
import {identifier, type CompilerPolicy, type CompilerAudit} from './boundary.js';

const querySchema = z.strictObject({
  schema:identifier, table:identifier, column:identifier,
  aggregate:z.enum(['count','distinct','sum','avg','min','max']),
  filters:z.array(z.strictObject({column:identifier, op:z.enum(['eq','gte','lt']),
    value:z.string().min(1).max(160)})).max(8).default([]),
  // Untrusted text is compared to the exact scalar and never returned.
  claim:z.string().max(128).optional(),
});
const numeric = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/;
export function checkedQuery(value:unknown, policy:CompilerPolicy) {
  const result = querySchema.safeParse(value);
  if (!result.success) throw new KTeamError('compiler_query_invalid');
  const {schema,table,column,aggregate,filters,claim} = result.data;
  const allowed = policy.tables.find(t=>t.schema===schema && t.table===table)?.columns;
  if (!allowed?.includes(column) || filters.some(f=>!allowed.includes(f.column))) throw new KTeamError('compiler_column_denied',403);
  const operand = '"'+column+'"';
  const expression = aggregate==='distinct'?'count(DISTINCT '+operand+')':aggregate+'('+operand+')';
  const conditions = filters.map(({column,op},i)=>'"'+column+'" '+({eq:'=',gte:'>=',lt:'<'})[op]+' $'+(i+1));
  const sql = 'SELECT '+expression+'::text AS value FROM "'+schema+'"."'+table+'"'+
    (conditions.length?' WHERE '+conditions.join(' AND '):'');
  return {sql,parameters:filters.map(f=>f.value),claim,aggregate,schema,table,column};
}

// Use fixed identifiers and simple built-in types. Ignore defaults, comments, statistics, views and foreign tables.
const descriptorSql = `
SELECT c.oid::text AS relation,a.attnum,a.attname AS name,t.typname AS type,a.attnotnull AS required
FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON c.relnamespace=n.oid
JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid
JOIN pg_catalog.pg_type t ON a.atttypid=t.oid
WHERE n.nspname=$1 AND c.relname=$2 AND c.relkind IN ('r','p')
AND t.typnamespace='pg_catalog'::regnamespace AND t.typname=ANY($4::text[])
AND a.attnum>0 AND NOT a.attisdropped AND a.attname=ANY($3::text[])
AND has_column_privilege(c.oid,a.attnum,'SELECT')
AND (NOT c.relrowsecurity OR row_security_active(c.oid)) ORDER BY a.attnum`;
const numericTypes = ['int2','int4','int8','float4','float8','numeric'];
const allowedTypes = [...numericTypes,'bool','text','varchar','bpchar','timestamp','timestamptz','date','uuid','time'];
type Table = CompilerPolicy['tables'][number];
type Column = {relation:string;attnum:number;name:string;type:string;required:boolean};
async function describe(db:Client, table:Table) {
  const rows = (await db.query<Column>(descriptorSql,[table.schema,table.table,table.columns,allowedTypes])).rows;
  if (rows.length!==table.columns.length) throw new KTeamError('compiler_column_unavailable',403);
  return rows;
}

async function readOnly<T>(connection:ClientConfig, policy:CompilerPolicy, fn:(db:Client)=>Promise<T>) {
  // Network connections must terminate at a local tunnel to a read-only standby.
  const host = connection.host ?? '';
  if (!(host.startsWith('/') || host==='127.0.0.1' || host==='::1') || connection.connectionString)
    throw new KTeamError('compiler_endpoint_denied',403);
  const db = new Client({host,port:connection.port,user:policy.user,database:policy.database,
    password:connection.password,connectionTimeoutMillis:5000,application_name:'kteam-ontology-reader',
    options:'-c search_path=pg_catalog -c statement_timeout=10000 -c lock_timeout=2000'});
  db.on('error',()=>{ /* surface a sanitized error from the next operation */ });
  try {
    await db.connect();
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const {rows} = await db.query(`SELECT current_database() AS database,current_user AS role,
      pg_is_in_recovery() AS standby, current_setting('transaction_read_only') AS mode,
      rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication AS elevated
      FROM pg_roles WHERE rolname=current_user`);
    const check = rows[0];
    if (check?.database!==policy.database || check.role!==policy.user || check.elevated ||
      check.mode!=='on' || !check.standby) throw new KTeamError('compiler_replica_required',403);
    const output = await fn(db);
    await db.query('ROLLBACK');
    return output;
  } catch (error) {
    if (error instanceof KTeamError) throw error;
    throw new KTeamError('compiler_read_failed',502);
  } finally { await db.end().catch(()=>{}); }
}

export function answerAggregate(connection:ClientConfig,policy:CompilerPolicy,value:unknown,audit:CompilerAudit) {
  const query = checkedQuery(value,policy);
  const {sql,parameters,schema,table,column,aggregate,claim} = query;
  audit('query',{fingerprint:policy.fingerprint,schema,table,column,aggregate});
  return readOnly(connection,policy,async db=>{
    const columns = await describe(db,policy.tables.find(t=>t.schema===schema && t.table===table)!);
    if (!['count','distinct'].includes(aggregate) && !numericTypes.includes(columns.find(c=>c.name===column)!.type))
      throw new KTeamError('compiler_numeric_column_required');
    const {rows} = await db.query<{value:string|null}>(sql,parameters);
    const exact = rows[0]?.value;
    if (rows.length!==1 || exact===undefined || (exact!==null && !numeric.test(exact)))
      throw new KTeamError('compiler_numeric_result_invalid',409);
    // Never round through a binary float. Regenerate deterministically from the same result, without rerunning SQL.
    const regenerated = claim!==undefined && claim!==exact;
    audit(regenerated?'claim_mismatch':'verified',{fingerprint:policy.fingerprint});
    return {sql,parameters,regenerated,answer:exact===null?'无可用数值':exact,policyVersion:policy.version,
      fingerprint:policy.fingerprint};
  });
}

export function schemaSnapshot(connection:ClientConfig, policy:CompilerPolicy, audit:CompilerAudit) {
  const {samples,version,fingerprint} = policy;
  audit('schema',{version,fingerprint});
  return readOnly(connection,policy,async db=>{
    const tables = [];
    const relations = new Map<string,{schema:string;table:string;names:Map<number,string>}>();
    for (const table of policy.tables) {
      const rows = await describe(db,table);
      const {schema,table:name} = table;
      tables.push({schema,table:name,columns:rows.map(({name,type,required})=>({name,type,required}))});
      relations.set(rows[0]!.relation,{schema,table:name,names:new Map(rows.map(row=>[row.attnum,row.name]))});
    }
    const constraints = await db.query<{
      source:string;target:string;kind:'p'|'u'|'f';columns:number[];references:number[]|null;
    }>(`SELECT conrelid::text AS source,confrelid::text AS target,contype AS kind,conkey AS columns,confkey AS "references"
       FROM pg_constraint WHERE conrelid=ANY($1::oid[]) AND contype IN ('p','u','f') AND convalidated
       ORDER BY CASE WHEN contype='f' THEN 1 ELSE 0 END,oid`,[[...relations.keys()]]);
    const keys = [];
    for (const row of constraints.rows) {
      const source = relations.get(row.source)!;
      const target = relations.get(row.target);
      const columns = row.columns.map(index=>source.names.get(index));
      const references = row.references?.map(index=>target?.names.get(index));
      if (columns.includes(undefined) || (row.kind==='f' && (!target || !references || references.includes(undefined)))) continue;
      keys.push({schema:source.schema,table:source.table,columns,kind:row.kind,
        target:target && {schema:target.schema,table:target.table,columns:references}});
    }
    // Even opt-in samples are classified inside PostgreSQL. Only aggregate shape counts leave the database.
    let sampled = 0;
    if (samples) {
      const approval = samples.approval;
      audit('sample_start',{approval,fingerprint,expiresAt:samples.expiresAt,maxValues:samples.maxValues});
      for (const {schema,table,column} of samples.fields) {
        if (sampled>=samples.maxValues) break;
        if (Date.now()>=samples.expiresAt) throw new KTeamError('compiler_sampling_expired',403);
        const {rows} = await db.query<{shape:string;count:number}>(`SELECT CASE WHEN v IS NULL THEN 'null'
          WHEN v ~ '^[0-9]+$' THEN 'digits' WHEN v ~ '^[a-zA-Z]+$' THEN 'letters' ELSE 'mixed' END AS shape,
          count(*)::int AS count FROM (SELECT "${column}"::text AS v FROM "${schema}"."${table}" LIMIT $1) s GROUP BY 1`,
        [samples.maxValues-sampled]);
        if (Date.now()>=samples.expiresAt) throw new KTeamError('compiler_sampling_expired',403);
        sampled += rows.reduce((total,item)=>total+item.count,0);
        const field = tables.find(t=>t.schema===schema && t.table===table)!.columns.find(c=>c.name===column)!;
        Object.assign(field,{shapes:Object.fromEntries(rows.map(r=>[r.shape,r.count]))});
      }
      audit('sample_end',{approval,fingerprint,sampled});
    }
    audit('schema_complete',{fingerprint,tables:tables.length,sampled});
    return {version,fingerprint,tables,keys,sampled};
  });
}
