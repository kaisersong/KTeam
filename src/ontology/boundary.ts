import {z} from 'zod';
import {KTeamError} from '../errors.js';
import {createHash} from 'node:crypto';
import {canonical} from '../protocol/json.js';

export const SCHEMA_POLICY_VERSION = 'schema-only-v1';
export const EMBED_DIMENSIONS = 512;
export const EMBED_MODEL = 'bge-small-zh-v1.5';

// Operators own the connection and this allowlist. Neither is accepted from a model or an MCP request.
export const identifier = z.string().regex(/^[a-zA-Z_][a-zA-Z_0-9]{0,62}$/);
const selection = z.strictObject({schema:identifier,table:identifier,columns:z.array(identifier).min(1).max(256)});
const policySchema = z.strictObject({
  database:identifier,
  user:identifier,
  tables:z.array(selection).min(1).max(256),
  samples:z.strictObject({
    approval:z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/),
    fields:z.array(z.strictObject({schema:identifier,table:identifier,column:identifier})).min(1).max(32),
    mask:z.literal('shape'), maxValues:z.number().int().min(1).max(100),
    expiresAt:z.number().int().positive(), retention:z.literal('memory-only'),
  }).optional(),
});

export type CompilerPolicy = z.output<typeof policySchema> & {version:string;fingerprint:string};
export type CompilerAudit = (event:string, detail:Record<string,string|number>)=>void;

export function boundaryPolicy(value:unknown, now=Date.now()):CompilerPolicy {
  const parsed = policySchema.safeParse(value);
  if (!parsed.success) throw new KTeamError('compiler_policy_invalid');
  const {tables,samples} = parsed.data;
  const allowed = new Map<string,Set<string>>();
  for (const {schema,table,columns} of tables) {
    const name = schema+'.'+table;
    if (/^(pg_|information_schema$)/i.test(schema) || allowed.has(name) || new Set(columns).size!==columns.length)
      throw new KTeamError('compiler_policy_invalid');
    allowed.set(name,new Set(columns));
  }
  if (samples) {
    if (samples.expiresAt<=now || samples.expiresAt-now>86400000) throw new KTeamError('compiler_sampling_expired',403);
    const seen = new Set<string>();
    for (const {schema,table,column} of samples.fields) {
      const name = schema+'.'+table;
      if (!allowed.get(name)?.has(column) || seen.has(name+'.'+column)) throw new KTeamError('compiler_sampling_denied',403);
      seen.add(name+'.'+column);
    }
  }
  const fingerprint = createHash('sha256').update(canonical(parsed.data)).digest('hex');
  return {...parsed.data,version:samples?'masked-shape-v1':SCHEMA_POLICY_VERSION,fingerprint};
}

export function checkDimensions(expected:number, vector:unknown, stored:number[]) {
  if (expected!==EMBED_DIMENSIONS || !Array.isArray(vector) || vector.length!==expected ||
    !vector.every(n=>typeof n==='number' && Number.isFinite(n)) || stored.some(size=>size!==expected))
    throw new KTeamError('compiler_embedding_dimension_mismatch',409,
      {expected:EMBED_DIMENSIONS,configured:expected,model:Array.isArray(vector)?vector.length:null,stored});
}
