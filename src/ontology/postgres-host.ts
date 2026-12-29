import type {ClientConfig} from 'pg';
import {fields,KTeamError,record,text} from '../errors.js';
import {contextPack,timestamp} from './context.js';
import type {Candidate} from './types.js';

type Settings={tenant:string;domain:string;token:string;connection:ClientConfig};
type ReadTool='ontology_search'|'ontology_context_pack';
// Shared mode serves formal knowledge only. Collaboration facts and grants
// live in the local host (work projection + local store), so collab_* tools
// and taskId-scoped variants are explicitly unavailable here rather than
// silently denied as if the caller lacked permission.
export const sharedKnowledgeTools=[
  'ontology_search','ontology_get_concept','ontology_get_metric',
  'ontology_context_pack','ontology_propose_page','ontology_submit_feedback',
] as const;
export const sharedUnavailableTools=[
  'collab_get_task','collab_list_commitments','collab_propose_decision','collab_report_deviation',
] as const;
const denied=()=>new KTeamError('ontology_access_denied',403);
const configError=()=>new KTeamError('ontology_postgres_config_required',503);
const validName=/^[a-z][a-z0-9-]{0,47}$/;
const validToken=/^[a-f0-9]{64}$/;

function connectionOptions(input:ClientConfig):ClientConfig {
  const {host,user,database,password,ssl,port=5432}=input;
  if (input.connectionString!==undefined || input.stream!==undefined || !host?.trim() || !user?.trim() ||
    !database?.trim() || !Number.isInteger(port) || port<1 || port>65535) throw configError();
  const socket=host.startsWith('/');
  if (!socket && ssl!==true && (!ssl || ssl.rejectUnauthorized!==true || ssl.checkServerIdentity!==undefined))
    throw new KTeamError('ontology_postgres_tls_required',503);
  const ca=typeof ssl==='object'?ssl.ca:undefined;
  return {host,user,database,password,port,ssl:socket ? false : {rejectUnauthorized:true,ca},
    connectionTimeoutMillis:5000,statement_timeout:30000,query_timeout:35000};
}

// The host and every tool caller have independent capabilities. Never switch
// to the host credential when an agent's token has expired or been revoked.
export class PostgreSQLKnowledge {
  readonly tenant:string;
  readonly domain:string;
  readonly #token:string;
  readonly #connection:ClientConfig;

  constructor({tenant,domain,token,connection}:Settings) {
    if (!validName.test(tenant) || !validName.test(domain) || !validToken.test(token)) throw configError();
    this.tenant=tenant;
    this.domain=domain;
    this.#token=token;
    this.#connection=connectionOptions(connection);
  }

  async #request(token:string,op:string,input:Record<string,unknown>):Promise<unknown> {
    try {
      const {Client}=await import('pg');
      const {postgresOntology}=await import('./postgres.js');
      const client=new Client(this.#connection);
      let disconnected=false;
      client.on('error',()=>{disconnected=true;});
      try {
        await client.connect();
        const result=await postgresOntology(client,token,this.tenant,this.domain,op,input);
        if (disconnected) throw new KTeamError('ontology_postgres_operation_unknown',503);
        return result;
      } finally { await client.end(); }
    } catch(error) {
      if (error instanceof KTeamError) throw error;
      // No DSN, password or raw driver detail can cross the host boundary.
      throw new KTeamError('ontology_postgres_operation_unknown',503);
    }
  }

  async pack(term:string):Promise<ReturnType<typeof contextPack>> {
    return await this.#request(this.#token,'answer_context',{query:text(term,'term',160),budget:12000,tokenBudget:12000}) as ReturnType<typeof contextPack>;
  }

  async ingest(candidates:Candidate[]):Promise<void> {
    if (!candidates.length) return;
    // postgresOntology constructs a fresh, allowlisted payload before binding SQL.
    await this.#request(this.#token,'ingest',{candidates});
  }

  async read(tool:ReadTool,input:Record<string,unknown>):Promise<unknown> {
    if (tool!=='ontology_search' && tool!=='ontology_context_pack') throw denied();
    return this.#request(this.#token,tool==='ontology_search'?'search':'context',input);
  }

  async tool(token:string,tool:string,input:Record<string,unknown>):Promise<unknown> {
    if (!validToken.test(token) || token===this.#token) throw denied();
    record(input);
    if ((sharedUnavailableTools as readonly string[]).includes(tool))
      throw new KTeamError('ontology_collab_unavailable_shared',403);
    switch (tool) {
      case 'ontology_search':
      case 'ontology_context_pack':
        fields(input,tool==='ontology_search'?['query','asOf']:['query','asOf','budget','tokenBudget']);
        break;
      case 'ontology_get_concept':
      case 'ontology_get_metric':
        fields(input,['id','asOf']);
        text(input.id,'id',200);
        break;
      case 'ontology_propose_page':
        fields(input,['term','definition']);
        input={term:text(input.term,'term',80).normalize('NFKC').trim(),definition:text(input.definition,'definition',2000).trim()};
        break;
      case 'ontology_submit_feedback':
        fields(input,['id','comment']);
        input={id:text(input.id,'id',200),comment:text(input.comment,'comment',2000).trim()};
        break;
      default: throw denied();
    }
    if (input.asOf!==undefined) timestamp(input.asOf);
    return this.#request(token,tool,input);
  }
}

export function configuredKnowledge():PostgreSQLKnowledge|undefined {
  const {KTEAM_ONTOLOGY_PG_TENANT:tenant,KTEAM_ONTOLOGY_PG_DOMAIN:domain,KTEAM_ONTOLOGY_PG_TOKEN:token,
    PGHOST:host,PGUSER:user,PGDATABASE:database,PGPASSWORD:password,PGPORT,PGSSLMODE}=process.env;
  if (tenant===undefined && domain===undefined && token===undefined) return undefined;
  if (!tenant || !domain || !token) throw configError();
  return new PostgreSQLKnowledge({tenant,domain,token,connection:{host,user,database,password,
    port:PGPORT===undefined?5432:Number(PGPORT),ssl:PGSSLMODE==='verify-full'}});
}
