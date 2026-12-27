import {randomBytes, randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fields, KTeamError, record, text} from '../errors.js';
import {LOCAL_HUMAN} from '../service/collaboration.js';
import {ensurePrivateRoot} from '../service/config.js';
import {entityKey} from './mentions.js';
import {contextPack, normalize, timestamp} from './context.js';
import {candidates, digest, evidenceSchema, ingest, observations, storedSnippets, type EvidenceInput, type Snippet} from './evidence.js';
import type {Definition, Metric, Observation, PackItem, Signal} from './types.js';

const schema = `
  CREATE TABLE IF NOT EXISTS domains(name TEXT PRIMARY KEY, id TEXT UNIQUE NOT NULL, steward TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS grants(id TEXT PRIMARY KEY, domain TEXT NOT NULL REFERENCES domains(name),
    hash TEXT UNIQUE NOT NULL, propose INTEGER NOT NULL, revoked INTEGER);
  CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY, domain TEXT NOT NULL REFERENCES domains(name),
    principal TEXT NOT NULL, action TEXT NOT NULL, subject TEXT NOT NULL, at INTEGER NOT NULL, detail TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS domain_events ON events(domain,action,seq DESC);
  CREATE TABLE IF NOT EXISTS revisions(seq INTEGER PRIMARY KEY REFERENCES events(seq),
    domain TEXT NOT NULL, id TEXT NOT NULL, concept TEXT NOT NULL, revision INTEGER NOT NULL,
    status TEXT NOT NULL, valid_from INTEGER, UNIQUE(domain,id,revision));
  CREATE INDEX IF NOT EXISTS concept_versions ON revisions(domain,concept,seq DESC);
  CREATE VIEW IF NOT EXISTS current_pages AS
    SELECT r.*,e.detail FROM revisions r JOIN events e USING(seq)
    WHERE NOT EXISTS(SELECT 1 FROM revisions n WHERE n.domain=r.domain AND n.id=r.id AND n.seq>r.seq);
  ${evidenceSchema}
`;
const owner = LOCAL_HUMAN;
type Input = Record<string,unknown>;
function denied(): never { throw new KTeamError('ontology_access_denied',403); }
function conflict(): never { throw new KTeamError('ontology_revision_conflict',409); }
function invalid(): never { throw new KTeamError('ontology_invalid_input'); }
function name(value: unknown) {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(value)) invalid();
  return value;
}
function kind(value: unknown): Signal['kind'] {
  if (value === 'Metric' || value === 'Concept' || value === 'Rule' || value === 'Page') return value;
  invalid();
}
function metric(value: unknown): Metric {
  const input = record(value);
  const keys = ['formula','grain','timeBasis','filters','unit','owner'];
  fields(input,keys);
  return Object.fromEntries(keys.map(k => [k,text(input[k],k,k==='formula'?1000:200).trim()])) as Metric;
}
function page(row: Input): Definition { return JSON.parse(String(row.detail)); }
function query(value: unknown) {
  if (typeof value !== 'string' || value.length > 120) invalid();
  return normalize(value);
}
function matches(row: Pick<Definition,'term'|'definition'>, q: string) {
  return entityKey(row.term).includes(entityKey(q)) || normalize(row.definition).includes(q);
}

// One tenant per private host root. The authenticated main client is the local
// steward. A grant names one domain and never authorizes reading private sources.
export class OntologyStore {
  private readonly db: DatabaseSync;
  constructor(root: string, private readonly now = Date.now) {
    ensurePrivateRoot(root);
    this.db = new DatabaseSync(join(root,'ontology.sqlite'));
    this.db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=2000;');
    this.db.exec(schema);
  }
  close() { this.db.close(); }

  private transaction<T>(operation: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  private log(domain: string, principal: string, action: string, subject: string, data: unknown = {}) {
    return this.db.prepare('INSERT INTO events(domain,principal,action,subject,at,detail) VALUES(?,?,?,?,?,?)')
      .run(domain,principal,action,subject,this.now(),JSON.stringify(data)).lastInsertRowid;
  }
  requireDomain(value: unknown) {
    const domain = name(value);
    if (!this.db.prepare('SELECT 1 FROM domains WHERE name=? AND steward=?').get(domain,owner))
      throw new KTeamError('ontology_domain_missing',404);
    return domain;
  }

  private capture(domain: string, rows: EvidenceInput[], index?: (snippets:Snippet[])=>void) {
    const {added,duplicates,snippets} = ingest(this.db,domain,rows,this.now());
    this.log(domain,owner,'ingest',domain,{added,duplicates,observed:rows.length});
    index?.(snippets);
    const grouped = candidates(snippets);
    let bytes = 0;
    const preview = [];
    for (const item of grouped) {
      bytes += Buffer.byteLength(JSON.stringify(item))+1;
      if (bytes>1500000 || preview.length>=500) break;
      preview.push(item);
    }
    const links = grouped.filter(item=>item.sources.includes('message') && item.sources.includes('meeting')).length;
    return {added, duplicates, observed:rows.length, total:grouped.length, candidates:preview, links, evidence:snippets.length};
  }
  // Trusted connector entrypoint. The host never accepts records or actors from the wire.
  observe(domain: string, account: string, records: Observation[], index?: (snippets:Snippet[])=>void) {
    this.requireDomain(domain);
    const rows = observations(records,account);
    return this.transaction(() => this.capture(domain,rows,index));
  }

  private save(domain: string, principal: string, action: string, item: Definition) {
    const seq = this.log(domain,principal,action,item.id,item);
    this.db.prepare('INSERT INTO revisions VALUES(?,?,?,?,?,?,?)')
      .run(seq,domain,item.id,item.concept,item.revision,item.status,item.validFrom ?? null);
    return item;
  }
  private conceptFor(domain:string,term:string) {
    const name = entityKey(term);
    // Keep existing public URNs stable across upgrades, including references
    // from work items and previously submitted drafts.
    const prior = this.db.prepare(`SELECT concept,json_extract(detail,'$.term') AS term FROM current_pages
      WHERE domain=? AND status<>'rejected' ORDER BY status IN ('published','certified','deprecated') DESC,seq`)
      .all(domain).find(row=>entityKey(String(row.term))===name);
    if (prior) return String(prior.concept);
    const domainId = String(this.db.prepare('SELECT id FROM domains WHERE name=?').get(domain)!.id);
    return 'urn:kteam:'+domainId+':business:definition:'+digest([domainId,name]).slice(0,32);
  }

  private draft(domain: string, principal: string, input: Input) {
    const term = text(input.term,'term',80).trim();
    const definition = text(input.definition,'definition',2000).trim();
    const type = kind(input.kind);
    const evidence = input.evidence === undefined ? undefined : text(input.evidence,'evidence');
    if (evidence && !this.db.prepare('SELECT 1 FROM current_snippets WHERE domain=? AND id=? AND topic IN (?,?)')
      .get(domain,evidence,digest(normalize(term)),digest(entityKey(term)))) denied();
    if (input.metric !== undefined && type !== 'Metric') invalid();
    const spec = input.metric === undefined ? undefined : metric(input.metric);
    const concept = this.conceptFor(domain,term);
    const drafts = this.db.prepare("SELECT detail FROM current_pages WHERE domain=? AND concept=? AND status IN ('draft','review')")
      .all(domain,concept).map(page);
    const existing = drafts.find(d => d.author === principal && d.kind === type && d.definition === definition
      && d.evidence === evidence && JSON.stringify(d.metric) === JSON.stringify(spec));
    if (existing) return existing;
    const previous = this.latest(domain,concept);
    return this.save(domain,principal,'draft',{
      id: randomUUID(), concept, term, definition, kind:type, metric:spec, evidence, author:principal,
      revision:1, status:'draft', version:previous?.version ?? 0, recordedAt:this.now(),
    });
  }

  private latest(domain: string, concept: string) {
    const row = this.db.prepare(`SELECT detail FROM current_pages WHERE domain=? AND concept=?
      AND status IN ('published','certified','deprecated') ORDER BY seq DESC LIMIT 1`).get(domain,concept);
    return row && page(row);
  }
  private change(domain: string, action: string, input: Input) {
    const id = text(input.id,'id');
    const row = this.db.prepare('SELECT detail FROM current_pages WHERE domain=? AND id=?').get(domain,id);
    if (!row) denied();
    const item = page(row);
    if (item.revision !== input.revision) conflict();
    const now = this.now();
    const next = {...item,revision:item.revision+1, recordedAt:now};
    if ((action==='publish'||action==='submit') && this.conceptFor(domain,item.term)!==item.concept) conflict();
    if (action === 'submit') {
      if (item.status !== 'draft') conflict();
      const official = this.latest(domain,item.concept);
      if (official && item.kind!==official.kind) throw new KTeamError('ontology_kind_conflict',409);
      if (item.evidence && !this.currentSource(domain,item.evidence)) conflict();
      if (item.kind === 'Metric' && !item.metric) throw new KTeamError('ontology_metric_incomplete');
      next.status = 'review';
    } else {
      next.reason = text(input.reason,'reason',1000).trim();
      next.steward = owner;
      if (action === 'reject') {
        if (item.status !== 'draft' && item.status !== 'review') conflict();
        next.status = 'rejected';
      } else {
        const previous = this.latest(domain,item.concept);
        if ((previous?.version ?? 0) !== item.version) conflict();
        if (action === 'deprecate') {
          if (previous?.id !== id || !['published','certified'].includes(item.status)) conflict();
          next.status = 'deprecated';
          next.validFrom = now;
        } else {
          if (item.status !== 'review') conflict();
          if (item.evidence && !this.currentSource(domain,item.evidence)) conflict();
          const certified = item.kind === 'Metric';
          next.validFrom = input.validFrom === undefined && !certified ? now : timestamp(input.validFrom);
          next.validUntil = input.validUntil === undefined && !certified ? undefined : timestamp(input.validUntil);
          if ((next.validUntil !== undefined && next.validUntil <= next.validFrom) ||
            (previous?.validFrom !== undefined && next.validFrom < previous.validFrom)) invalid();
          next.replaces = previous?.id;
          next.status = certified ? 'certified' : 'published';
        }
        next.version++;
      }
    }
    return this.save(domain,owner,action,next);
  }

  private currentSource(domain:string,id:string, recorded=this.now()) {
    return this.db.prepare(`SELECT 1 FROM snippets s JOIN sources v ON s.source_seq=v.seq
      WHERE v.domain=? AND s.id=? AND v.recorded<=? AND NOT EXISTS
      (SELECT 1 FROM sources n WHERE n.domain=v.domain AND n.origin=v.origin AND n.seq>v.seq AND n.recorded<=?)`)
      .get(domain,id,recorded,recorded);
  }

  private formal(domain: string, at: number, recorded: number, q: string, id?: string) {
    // Filter after selecting the winning version. An expired replacement must
    // never resurrect the previous definition, even on an exact text match.
    const rows = this.db.prepare(`SELECT detail FROM (
      SELECT e.detail, row_number() OVER (PARTITION BY r.concept ORDER BY r.seq DESC) AS pos
      FROM revisions r JOIN events e USING(seq)
      WHERE r.domain=? AND r.status IN ('published','certified','deprecated') AND r.valid_from<=? AND e.at<=?
      ) WHERE pos=1`).all(domain,at,recorded);
    const competing = this.db.prepare(`SELECT 1 FROM revisions r JOIN events e USING(seq)
      WHERE r.domain=? AND r.concept=? AND r.status='review' AND e.at<=?
      AND NOT EXISTS (SELECT 1 FROM revisions n JOIN events t USING(seq)
        WHERE n.domain=r.domain AND n.id=r.id AND n.seq>r.seq AND t.at<=?)
      AND (json_extract(e.detail,'$.definition')<>? OR json_extract(e.detail,'$.kind')<>?
        OR json_extract(e.detail,'$.metric') IS NOT ?) LIMIT 1`);
    const variants = this.db.prepare(`SELECT COUNT(DISTINCT json_extract(s.content,'$.excerpt')) AS n
      FROM snippets s JOIN sources v ON v.seq=s.source_seq
      WHERE v.domain=? AND s.content IS NOT NULL AND s.relation='defines' AND s.topic IN (?,?) AND v.recorded<=?
      AND NOT EXISTS(SELECT 1 FROM sources n WHERE n.domain=v.domain
        AND n.origin=v.origin AND n.seq>v.seq AND n.recorded<=?)`);
    const results: PackItem[] = [];
    const active=rows.map(page).filter(item=>item.status!=='deprecated' && (item.validUntil===undefined || at<item.validUntil));
    const counts=new Map<string,number>();
    for (const item of active) {
      const key=entityKey(item.term);
      counts.set(key,(counts.get(key)??0)+1);
    }
    for (const item of active) {
      if ((id && item.concept!==id) || !matches(item,q)) continue;
      const conflict = counts.get(entityKey(item.term))!>1 || !!competing.get(domain,item.concept,recorded,recorded,item.definition,item.kind,
        item.metric?JSON.stringify(item.metric):null)
        || Number(variants.get(domain,digest(normalize(item.term)),digest(entityKey(item.term)),recorded,recorded)?.n)>1;
      results.push({
        id:item.concept, kind:item.kind, term:item.term, definition:item.definition, metric:item.metric,
        status:item.status, version:item.version, validFrom:item.validFrom!, validUntil:item.validUntil,
        recordedAt:item.recordedAt, source:{approval:item.id,steward:item.steward!},
        conflict, stale:!!item.evidence && !this.currentSource(domain,item.evidence,recorded),
      });
    }
    const rank = (item: PackItem) => Number(entityKey(item.term)===entityKey(q))*4 + Number(!item.stale)*2 + Number(item.kind==='Rule');
    return results.sort((a,b)=>rank(b)-rank(a) || b.recordedAt-a.recordedAt);
  }

  private search(domain:string, principal:string, tool:string, input:Input) {
    const get = tool==='ontology_get_concept' || tool==='ontology_get_metric';
    const pack = tool==='ontology_context_pack';
    if (!get && !pack && tool!=='ontology_search') denied();
    fields(input,[get?'id':'query','asOf',...(pack?['budget']:[]),...(principal===owner?['recordedAt']:[])]);
    const id = get ? text(input.id,'id',200) : undefined;
    const q = get ? '' : query(input.query);
    const items = this.formal(domain,input.asOf===undefined?this.now():timestamp(input.asOf),
      input.recordedAt===undefined?this.now():timestamp(input.recordedAt),q,id);
    const result = pack ? contextPack(items,input.budget) : {items:items.slice(0,50),total:items.length};
    if (get && (!items.length || (items[0]!.kind==='Metric') !== (tool==='ontology_get_metric')))
      throw new KTeamError('ontology_not_found',404);
    this.log(domain,principal,tool,id ?? domain,{versions:result.items.map(i=>[i.id,i.version])});
    return result;
  }

  tool(token:string, value:unknown) {
    const request = record(value);
    fields(request,['tool','input']);
    const tool = text(request.tool,'tool',60);
    const input = record(request.input);
    return this.transaction(() => {
      const grant = this.db.prepare('SELECT id,domain,propose FROM grants WHERE hash=? AND revoked IS NULL').get(digest(token));
      if (!grant) denied();
      const domain = String(grant.domain), principal = 'agent:'+String(grant.id);
      if (tool==='ontology_propose_page' || tool==='ontology_submit_feedback') {
        if (grant.propose!==1) denied();
        if (tool==='ontology_propose_page') {
          fields(input,['term','definition']);
          const item = this.draft(domain,principal,{...input,kind:'Page'});
          return {id:item.id,status:item.status};
        }
        fields(input,['id','comment']);
        const id = text(input.id,'id',200);
        if (!this.formal(domain,this.now(),this.now(),'',id).length) denied();
        this.log(domain,principal,'feedback',id,{comment:text(input.comment,'comment',2000)});
        return {id};
      }
      return this.search(domain,principal,tool,input);
    });
  }

  cloudSource(domain:string, action:unknown, input:Input) {
    let evidence:unknown;
    if (action==='draft') evidence=input.evidence;
    else if (action==='submit' || action==='publish') {
      const current = this.db.prepare('SELECT detail FROM current_pages WHERE domain=? AND id=?').get(domain,text(input.id,'id'));
      if (current) evidence=page(current).evidence;
    }
    if (typeof evidence!=='string') return;
    const source=this.db.prepare(`SELECT source_id,version FROM current_snippets
      WHERE domain=? AND id=? AND source IN ('message','meeting')`).get(domain,evidence);
    if (source) return {sourceId:String(source.source_id),version:String(source.version)};
  }

  recordGroupRead(domain:string) {
    this.log(domain,owner,'groups',domain);
  }

  // The work service owns status and room access. Keep only a per-domain
  // reference and always intersect it with the current authorized projection.
  linkWork(domain:string, id:string, expectedVersion:unknown, work:{roomId:string;id:string;version:string}) {
    const item = this.formal(domain,this.now(),this.now(),'',id)[0];
    if (!item) denied();
    if (expectedVersion!==item.version) conflict();
    const ref = digest([domain,work.roomId,work.id]);
    const prior = this.db.prepare(`SELECT json_extract(detail,'$.version') AS version,
      json_extract(detail,'$.workVersion') AS workVersion FROM events WHERE domain=? AND subject=? AND action='about'
      AND json_extract(detail,'$.ref')=? ORDER BY seq DESC LIMIT 1`).get(domain,id,ref);
    if (prior?.version!==item.version || prior.workVersion!==work.version)
      this.log(domain,owner,'about',id,{ref,version:item.version,workVersion:work.version});
    return {id,version:item.version};
  }
  work(domain:string, facts:{items:{roomId:string;id:string;version:string}[];incomplete:boolean}, id?:string) {
    const refs = new Map(this.db.prepare(`SELECT detail FROM events WHERE domain=? AND action='about'
      AND subject=? ORDER BY seq`).all(domain,id??'').map(row=>{
        const link=JSON.parse(String(row.detail));
        return [link.ref,link] as const;
      }));
    const items = facts.items.flatMap(item=>{
      const ref = refs.get(digest([domain,item.roomId,item.id]));
      if (id && !ref) return [];
      return [{...item,...(ref?{linkedVersion:ref.version,workChanged:ref.workVersion!==item.version}:{})}];
    });
    this.log(domain,owner,'work',id??domain,{count:items.length});
    return {items,incomplete:facts.incomplete};
  }

  importModel(domain:string, rows: {sourceId:string;signal:Signal}[]) {
    this.requireDomain(domain);
    return this.transaction(() => this.capture(domain,rows.map(({sourceId,signal}) => ({
      source:'ossie', scope:domain, sourceId, version:digest(signal), signals:[signal], occurredAt:this.now(),
    }))));
  }

  admin(value:unknown):unknown {
    const request = record(value);
    const {action,domain:raw,...input} = request;
    if (action === 'domains') {
      fields(request,['action']);
      const domains = this.db.prepare('SELECT name FROM domains WHERE steward=? ORDER BY name').all(owner).map(r=>r.name);
      return {domains};
    }
    const domain = name(raw);
    return this.transaction(() => {
      if (action === 'create') {
        fields(input,[]);
        const created = this.db.prepare('INSERT OR IGNORE INTO domains VALUES(?,?,?)').run(domain,randomUUID(),owner);
        if (created.changes) this.log(domain,owner,action,domain);
        return {domain};
      }
      this.requireDomain(domain);
      switch (action) {
        case 'grant': {
          fields(input,['propose']);
          if (typeof input.propose !== 'boolean') invalid();
          const token = randomBytes(32).toString('hex'), id = randomUUID();
          this.db.prepare('INSERT INTO grants VALUES(?,?,?,?,NULL)').run(id,domain,digest(token),Number(input.propose));
          this.log(domain,owner,action,id,{propose:input.propose});
          return {id,token};
        }
        case 'revoke': {
          fields(input,['id']);
          const id = text(input.id,'id');
          if (!this.db.prepare('UPDATE grants SET revoked=? WHERE domain=? AND id=? AND revoked IS NULL')
            .run(this.now(),domain,id).changes) denied();
          this.log(domain,owner,action,id);
          return {id};
        }
        case 'document': {
          fields(input,['sourceId','text']);
          const sourceId = text(input.sourceId,'source_id',160);
          const content = text(input.text,'text',100000);
          return this.capture(domain,observations([{sourceId,scope:domain,text:content,
            kind:'document',actor:owner,occurredAt:this.now()}],domain));
        }
        case 'draft':
          fields(input,['term','kind','definition','metric','evidence']);
          return this.draft(domain,owner,input);
        case 'submit': case 'reject': case 'publish': case 'deprecate':
          fields(input,['id','revision',...(action==='submit'?[]:['reason']),
            ...(action==='publish'?['validFrom','validUntil']:[])]);
          return this.change(domain,action,input);
        case 'search': case 'context':
          return this.search(domain,owner,action==='search'?'ontology_search':'ontology_context_pack',input);
        case 'list': {
          fields(input,['query','offset']);
          const q = query(input.query ?? '');
          const offset = input.offset ?? 0;
          if (typeof offset!=='number' || !Number.isSafeInteger(offset) || offset<0) invalid();
          const items = this.db.prepare(`SELECT detail FROM current_pages WHERE domain=?
            ORDER BY status IN ('draft','review') DESC, seq DESC`).all(domain).map(page).filter(i=>matches(i,q));
          const current = this.formal(domain,this.now(),this.now(),q);
          const groups = candidates(storedSnippets(this.db,domain)).filter(i=>entityKey(i.term).includes(entityKey(q)));
          this.log(domain,owner,action,domain,{offset});
          const end = offset+40;
          return {items:items.slice(offset,end),current:current.slice(offset,end),candidates:groups.slice(offset,end),
            truncated:Math.max(items.length,current.length,groups.length)>end};
        }
        case 'trace': {
          fields(input,['id']);
          const id = text(input.id,'id');
          const timeline = this.db.prepare(`SELECT detail FROM revisions r JOIN events e USING(seq)
            WHERE r.domain=? AND (r.concept=? OR r.id=?) ORDER BY r.seq DESC LIMIT 50`).all(domain,id,id).map(page);
          if (!timeline.length) denied();
          const source = this.db.prepare(`SELECT s.id,s.source,s.source_id AS sourceId,s.occurred,s.actor,s.relation,s.confidence,
            v.version,v.recorded,s.content FROM snippets s JOIN sources v ON s.source_seq=v.seq WHERE v.domain=? AND s.id=?`);
          const evidence = [...new Set(timeline.map(i=>i.evidence))].flatMap<Input>(ref=>{
            if (!ref) return [];
            const row=source.get(domain,ref);
            if (!row || row.content===null) return [{id:ref,private:true}];
            return [{...row,content:JSON.parse(String(row.content))}];
          });
          this.log(domain,owner,action,id);
          return {timeline,evidence};
        }
        case 'audit': {
          fields(input,[]);
          const events = this.db.prepare(`SELECT seq,principal,action,subject,at,
            CASE WHEN action='feedback' THEN json_extract(detail,'$.comment') END AS feedback
            FROM events WHERE domain=? ORDER BY seq DESC LIMIT 100`).all(domain);
          this.log(domain,owner,action,domain);
          return {events};
        }
        default: invalid();
      }
    });
  }
}
