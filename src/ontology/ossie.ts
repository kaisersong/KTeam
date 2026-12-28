import {unzipSync} from 'fflate';
import {crc32} from 'node:zlib';
import {createHash} from 'node:crypto';
import {JSON_SCHEMA, load} from 'js-yaml';
import {KTeamError, record} from '../errors.js';
import type {Signal} from './types.js';

type Row = Record<string,unknown>;
type Bundle = {semantic_model:string; ontology:string; mapping:string};
type Entry = {sourceId:string; signal:Signal};
export type ModelEntry = Entry & {lineage:{
  collection?:ReturnType<typeof import('./collection.js').collectionReceipt>;
  model:string; ontology:string; mapping:string; path:string[]; documents:Record<string,string>;
  externalClaim:'declared'|'mentioned'|'denied'|'unknown'; fields:string[]; itemHash:string; policyVersion:string;
}};
const reject = ():never => { throw new KTeamError('ontology_ossie_invalid'); };
const digest = (value:unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function document(yaml: string):Row {
  if (typeof yaml!=='string' || Buffer.byteLength(yaml)>512*1024) reject();
  let nodes = 0;
  const doc = record(load(yaml,{
    schema:JSON_SCHEMA, maxDepth:32, maxTotalMergeKeys:0,
    listener(event,state) {
      if (event==='close' && (state.anchor!==null || ++nodes>30000)) reject();
    },
  }));
  if (doc.version!=='0.3.0.dev0') reject();
  return doc;
}

function name(value:unknown):string {
  if (typeof value!=='string' || value.length>80 || !/^[\p{L}\p{N}_][\p{L}\p{N} _.()-]*$/u.test(value) || value!==value.trim()) return reject();
  return value;
}

function rows(value:unknown, required=false): Row[] {
  if (value===undefined && !required) return [];
  if (!Array.isArray(value) || (required && !value.length)) return reject();
  return value.map(record);
}

function named(value:unknown, required=false, key='name') {
  const result = new Map<string,Row>();
  for (const item of rows(value,required)) {
    const id = name(item[key]);
    if (result.has(id)) reject();
    result.set(id,item);
  }
  return result;
}

// Keep the formula fingerprint for revision tracking, never the SQL, samples or model instructions.
function expression(item:Row) {
  const expr=record(item.expression);
  if (expr.nonportable_dialects!==undefined) {
    const variants=named(expr.nonportable_dialects,true,'dialect');
    const pairs=[...variants].map(([dialect,row])=>{
      if (typeof row.expression!=='string' || !row.expression.trim()) return reject();
      return [dialect,digest(row.expression)];
    });
    if (expr.sql!==undefined) {
      if (typeof expr.sql!=='string' || !expr.sql.trim()) return reject();
      pairs.push(['sql',digest(expr.sql)]);
    }
    return digest(pairs.sort()).slice(0,16);
  }
  const sql = expr.sql;
  if (typeof sql!=='string' || !sql.trim()) reject();
  return digest(sql).slice(0,16);
}

function tableSource(value:unknown) {
  if (typeof value==='string' && value.trim()) {
    return /^[\p{L}\p{N}_.-]{1,120}$/u.test(value) ? value : '来源摘要 '+digest(value).slice(0,16);
  }
  const source = record(value);
  if (source.kind!=='table' || !Array.isArray(source.identifier) || !source.identifier.length) return reject();
  return source.identifier.map(name).join('.');
}

const builtins = new Set(['String','Boolean','Integer','Float','Decimal','Date','DateTime','Time','DateTimeTz','Opaque']);

/** Import only named structural metadata and field mappings. No object grants are accepted. */
function project(input:Bundle) {
  const model = document(input.semantic_model), ontology = document(input.ontology), mapping = document(input.mapping);
  const modelName = name(model.name), ontologyName = name(ontology.name), mappingName = name(mapping.name);
  if (record(mapping.semantic_model_ref).name!==modelName || record(mapping.ontology_ref).name!==ontologyName) reject();

  const entries:ModelEntry[] = [];
  const documents=Object.fromEntries(Object.entries(input).map(([key,yaml])=>
    [key,createHash('sha256').update(yaml).digest('hex')]));
  const emitted=new Set<string>();
  function emit(key:string[],term:string,kind:Signal['kind'],detail:string,item:Row,refs:string[]=[]) {
    if (entries.length>=2000 || term.length>80) reject();
    const sourceId = digest([modelName,ontologyName,mappingName,...key]);
    const description = typeof item.description==='string' ? item.description.replace(/[\p{Cc}\p{Cf}\s]+/gu,' ').trim() : '';
    if (emitted.has(sourceId)) reject();
    emitted.add(sourceId);
    const externalClaim=item.certified===true || item.status==='certified'?'declared':
      item.certified===false?'denied':/\bcertified\b|已认证/iu.test(description)?'mentioned':'unknown';
    // External endorsements and free-form SQL annotations stay out of the proposed wording.
    const value = [modelName,term,detail,externalClaim==='unknown' && kind==='Concept'?description:''].filter(Boolean).join(' · ');
    const excerpt = value.length>240 ? value.slice(0,220).replace(/[\uD800-\uDBFF]$/,'')+'… #'+digest(value).slice(0,16) : value;
    entries.push({sourceId,lineage:{model:modelName,ontology:ontologyName,mapping:mappingName,path:key,
      documents,externalClaim,fields:refs,itemHash:digest(item),policyVersion:'import-structure-v1'},signal:{term,kind,excerpt,confidence:0.8,relation:'defines'}});
  }

  const fields = new Set<string>();
  function metrics(value:unknown, dataset='') {
    for (const [id,metric] of named(value)) {
      emit(['metric',dataset,id],dataset ? dataset+'.'+id : id,'Metric','指标表达式摘要 '+expression(metric),metric);
    }
  }
  const datasets = named(model.datasets,true);
  for (const [dataset,table] of datasets) {
    const source = tableSource(table.source);
    for (const [field,column] of named(table.fields)) {
      const qualified = dataset+'.'+field;
      if (fields.has(qualified)) reject();
      fields.add(qualified);
      emit(['field',dataset,field],'字段 '+qualified,'Property',source+' · 表达式摘要 '+expression(column),column);
    }
    metrics(table.metrics,dataset);
  }
  metrics(model.metrics);
  // Some exports only carry calculated measures in the native semantic layer.
  // Read the known structural subset, never prompts, samples or executable SQL.
  for (const extension of rows(model.nonportable_extensions)) {
    const data=extension.data;
    if (!data || typeof data!=='object' || !('native_document' in data)) continue;
    const semantic=record(data.native_document).semantic_layer;
    if (!semantic || !record(semantic).sql_attributes) continue;
    const layer=record(semantic);
    const terms=named(layer.terms,false,'id');
    const attributes=record(layer.sql_attributes);
    for (const group of ['manual','sql','table','bridge_table']) {
      for (const row of rows(attributes[group])) {
        const parent=terms.get(name(row.term_id));
        if (!parent || typeof row.sql!=='string' || !row.sql.trim()) return reject();
        const metricName=name(row.name), term=name(parent.name);
        emit(['calculated',group,term,metricName],metricName,'Metric',term+' · 表达式摘要 '+digest(row.sql).slice(0,16),row);
      }
    }
  }
  function endpoint(dataset:unknown, columns:unknown):string[] {
    if (!datasets.has(name(dataset)) || !Array.isArray(columns) || !columns.length) return reject();
    return columns.map(column=>{
      const ref = dataset+'.'+name(column);
      if (!fields.has(ref)) reject();
      return ref;
    });
  }
  for (const [id,join] of named(model.relationships)) {
    const from = endpoint(join.from,join.from_columns), to = endpoint(join.to,join.to_columns);
    if (from.length!==to.length) reject();
    emit(['join',id],'连接 '+id,'SourceMapping',from.join(', ')+' → '+to.join(', '),join,[...from,...to]);
  }

  // The older standalone format called the concepts array "ontology" and its names "concept".
  if (ontology.concepts!==undefined && ontology.ontology!==undefined) reject();
  const concepts = ontology.concepts===undefined ? named(ontology.ontology,true,'concept') : named(ontology.concepts,true);
  function concept(value:unknown) {
    const id = name(value);
    if (!concepts.has(id) && !builtins.has(id)) reject();
    return id;
  }
  const links = new Map<string,Set<string>>();
  for (const entry of rows(mapping.concept_mappings,true)) {
    const target = name(entry.concept);
    if (!concepts.has(target)) reject();
    const refs = links.get(target) ?? new Set<string>();
    links.set(target,refs);
    function walk(node:Row) {
      if (node.concept!==undefined) concept(node.concept);
      if (node.expression!==undefined) {
        const expr = node.expression;
        if (typeof expr!=='string') return reject();
        const ref = expr.split(/\s+WHERE\s+/i,1)[0]!.trim();
        if (!fields.has(ref)) reject();
        refs.add(expr.trim()===ref ? ref : ref+' 条件摘要 '+digest(expr).slice(0,16));
      } else if (node.object_mapping!==undefined) walk(record(node.object_mapping));
      else if (node.referent_mappings===undefined) reject();
      for (const sub of rows(node.referent_mappings)) walk(sub);
      for (const child of rows(node.children)) walk(child);
    }
    const objects = [...rows(entry.object_mappings),...rows(entry.link_mappings)];
    if (!objects.length) reject();
    for (const object of objects) walk(object);
    if (!refs.size) reject();
  }
  for (const [id,item] of concepts) {
    if (item.type!=='EntityType' && item.type!=='ValueType') reject();
    const refs = [...(links.get(id) ?? [])].sort();
    emit(['concept',id],id,'Concept',[item.type,...refs].join(' · '),item,refs);
    for (const [rel,definition] of named(item.relationships)) {
      const targets = rows(definition.roles).map(role=>concept(role.concept));
      emit(['relation',id,rel],'关系 '+id+'.'+rel,'Relationship',[id,...targets].join(' → '),definition);
    }
  }
  return entries;
}

export function ossieCandidates(input:Bundle):Entry[] {
  return modelEntries(input).map(({sourceId,signal})=>({sourceId,signal}));
}

export function modelEntries(input:Bundle):ModelEntry[] {
  // Parser diagnostics can include verbatim lines from the source.
  try { return project(input); }
  catch { return reject(); }
}

// The exchange format has exactly three root files. Never extract paths or
// allocate an advertised output buffer until checking every directory entry.
export function readModelArchive(data:Buffer):Bundle {
  try {
    const end=data.length-22;
    if (end<0 || data.length>180000 || data.readUInt32LE(end)!==0x06054b50 ||
      data.readUInt32LE(end+4)!==0 || data.readUInt16LE(end+8)!==3 ||
      data.readUInt16LE(end+10)!==3 || data.readUInt16LE(end+20)!==0) reject();
    let pos=data.readUInt32LE(end+16);
    const names=['semantic_model.yaml','ontology.yaml','mapping.yaml'];
    const expected=new Map<string,{size:number;crc:number}>();
    for (let index=0;index<3;index++) {
      if (data.readUInt32LE(pos)!==0x02014b50 || data.readUInt16LE(pos+8)&1) reject();
      const size=data.readUInt32LE(pos+24), length=data.readUInt16LE(pos+28);
      const name=data.toString('utf8',pos+46,pos+46+length);
      if (!names.includes(name) || expected.has(name) || !size || size>512*1024) reject();
      expected.set(name,{size,crc:data.readUInt32LE(pos+16)});
      pos+=46+length+data.readUInt16LE(pos+30)+data.readUInt16LE(pos+32);
    }
    if (pos!==end) reject();
    const extracted=unzipSync(data,{filter:file=>{
      if (file.originalSize!==expected.get(file.name)?.size || file.size>data.length) reject();
      return true;
    }});
    const read=(key:string)=>{
      const row=expected.get(key)!, file=extracted[key];
      if (!file || file.length!==row.size || crc32(file)!==row.crc) return reject();
      return new TextDecoder('utf-8',{fatal:true}).decode(file);
    };
    return {semantic_model:read(names[0]!),ontology:read(names[1]!),mapping:read(names[2]!)};
  } catch { return reject(); }
}
