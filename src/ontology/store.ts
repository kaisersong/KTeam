import {definitionKinds,verifyTransition} from './lifecycle.js';
import {homePage,homeQuery,homeMap,withScopeConflicts,type LocalKnowledge} from './home.js';
import {Collaboration,needsWork} from './collab.js';
import type {CollaborationFacts} from './collab-projection.js';
import type {ModelEntry} from './ossie.js';
import {randomBytes, randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fields, KTeamError, record, text} from '../errors.js';
import {LOCAL_HUMAN} from '../service/collaboration.js';
import {ensurePrivateRoot} from '../service/config.js';
import {entityKey,exactMentionSpan} from './mentions.js';
import {safeSourceText} from './extract.js';
import {contextPack, normalize, timestamp} from './context.js';
import {candidates, digest, evidenceSchema, ingest, observations, storedSnippets, type EvidenceInput, type Snippet} from './evidence.js';
import type {Definition, Metric, Observation, PackItem} from './types.js';

const schema = `
  CREATE TABLE IF NOT EXISTS domains(name TEXT PRIMARY KEY, id TEXT UNIQUE NOT NULL, steward TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS ontology_home(steward TEXT PRIMARY KEY, domain TEXT UNIQUE NOT NULL REFERENCES domains(name));
  CREATE TABLE IF NOT EXISTS grants(id TEXT PRIMARY KEY, domain TEXT NOT NULL REFERENCES domains(name),
    hash TEXT UNIQUE NOT NULL, propose INTEGER NOT NULL, revoked INTEGER, expires_at INTEGER);
  CREATE TABLE IF NOT EXISTS collab_grants(id TEXT PRIMARY KEY REFERENCES grants(id));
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
  CREATE TABLE IF NOT EXISTS import_lineage(
    id TEXT PRIMARY KEY REFERENCES snippets(id), detail TEXT NOT NULL);
  CREATE TRIGGER IF NOT EXISTS immutable_events BEFORE UPDATE ON events
    BEGIN SELECT RAISE(ABORT,'immutable_ontology_event'); END;
  CREATE TRIGGER IF NOT EXISTS permanent_events BEFORE DELETE ON events
    BEGIN SELECT RAISE(ABORT,'immutable_ontology_event'); END;
  CREATE VIEW IF NOT EXISTS rejected_snippets AS
    SELECT r.domain,r.concept,r.id,r.detail,r.seq FROM current_pages r
    WHERE r.status='rejected' AND EXISTS(
      SELECT 1 FROM current_pages c WHERE c.domain=r.domain AND c.concept=r.concept AND c.id<>r.id
        AND c.status IN ('review','published','certified','deprecated')
        AND (json_extract(c.detail,'$.definition')<>json_extract(r.detail,'$.definition')
          OR json_extract(c.detail,'$.kind')<>json_extract(r.detail,'$.kind')
          OR json_extract(c.detail,'$.metric') IS NOT json_extract(r.detail,'$.metric')));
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
function kind(value: unknown): Definition['kind'] {
  for (const k of definitionKinds) if (k===value) return k;
  invalid();
}
// Legacy page kinds share their canonical entity, so a Page can never
// downgrade a Metric. Schema declarations have independent identities.
function namespace(value:unknown) {
  return ['Concept','Page','Rule','Metric'].includes(String(value))?'definition':String(value);
}
const entityName=(item:Definition)=>JSON.stringify([namespace(item.kind),entityKey(item.term)]);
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
    // Grants issued before expiry existed keep expires_at NULL (no expiry);
    // only newly issued grants can carry a deadline.
    const columns=this.db.prepare('PRAGMA table_info(grants)').all().map(row=>String(row.name));
    if (!columns.includes('expires_at')) this.db.exec('ALTER TABLE grants ADD COLUMN expires_at INTEGER');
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

  private ownedDomains() {
    return this.db.prepare('SELECT name FROM domains WHERE steward=? ORDER BY name').all(owner).map(r=>String(r.name));
  }
  private homeDomain() {
    const home=this.db.prepare('SELECT domain FROM ontology_home WHERE steward=?').get(owner);
    return home && this.requireDomain(home.domain);
  }
  requireHome(value:unknown) {
    const domain=this.requireDomain(value);
    if(domain!==this.homeDomain())denied();
    return domain;
  }
  // Called inside BEGIN IMMEDIATE. Never choose a legacy grant's target for
  // new private material, even when it is the only existing scope.
  private ensureHome(domains:string[]) {
    const home=this.homeDomain();
    if (home) return home;
    let domain=domains.length===1 && !this.db.prepare('SELECT 1 FROM grants WHERE domain=?').get(domains[0]!)
      ? domains[0] : undefined;
    if (!domain) {
      domain=this.db.prepare("SELECT 1 FROM domains WHERE name='personal'").get()?'personal-'+randomUUID():'personal';
      this.db.prepare('INSERT INTO domains VALUES(?,?,?)').run(domain,randomUUID(),owner);
      this.log(domain,owner,'create',domain);
      domains.push(domain);
    }
    this.db.prepare('INSERT INTO ontology_home VALUES(?,?)').run(owner,domain);
    return domain;
  }

  private listing(domain:string,q:string):LocalKnowledge {
    const items = this.db.prepare(`SELECT detail FROM current_pages WHERE domain=?
      ORDER BY status IN ('draft','review') DESC, seq DESC`).all(domain).map(page).filter(i=>matches(i,q));
    const now=this.now();
    const current = this.formal(domain,now,now,q);
    const conflicts=new Set(current.filter(i=>i.conflict).map(i=>entityKey(i.term)));
    const groups = candidates(storedSnippets(this.db,domain)).filter(i=>entityKey(i.term).includes(entityKey(q)))
      .map(i=>conflicts.has(entityKey(i.term))?{...i,conflict:true,suggestion:undefined}:i);
    return {domain,items,current,candidates:groups};
  }

  private home(action:'home'|'home-map',input:Input) {
    if (action==='home-map') fields(input,[]);
    const query=homeQuery(input);
    return this.transaction(()=>{
      const domains=this.ownedDomains();
      const domain=this.ensureHome(domains);
      const scopes=domains.map(scope=>{
        const data=this.listing(scope,'');
        data.items=this.history(scope,data.items);
        const now=this.now();
        data.decisions=this.decisions(scope,now,now,'',data.current);
        this.log(scope,owner,action,scope,{offset:query.offset,view:query.view});
        return data;
      });
      return action==='home-map'?homeMap(scopes):homePage(scopes,{domain,shared:false,limited:false},query);
    });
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
  observe(domain: string, account: string, records: Observation[], index?: (snippets:Snippet[])=>void,subject?:string) {
    this.requireDomain(domain);
    const rows = observations(records,account);
    if(subject){
      const key=entityKey(subject);
      for(const [i,row]of rows.entries()){
        row.signals=row.signals.filter(s=>entityKey(s.term)===key);
        if(row.signals.length)continue;
        // A cross-source subject may lack its original title anchor in a
        // small review sample. An exact text hit is still only a mention.
        const body=safeSourceText(records[i]!.text,row.source==='meeting');
        const hit=exactMentionSpan(body,subject);
        if(!hit)continue;
        const excerpt=body.slice(Math.max(0,hit.start-48),hit.end+48);
        row.signals.push({term:subject,kind:'Concept',relation:'mentions',confidence:.5,excerpt});
      }
      if(!rows.some(r=>r.signals.length))throw new KTeamError('ontology_source_changed',409);
    }
    return this.transaction(() => this.capture(domain,rows,index));
  }

  private save(domain: string, principal: string, action: string, item: Definition) {
    const seq = this.log(domain,principal,action,item.id,item);
    this.db.prepare('INSERT INTO revisions VALUES(?,?,?,?,?,?,?)')
      .run(seq,domain,item.id,item.concept,item.revision,item.status,item.validFrom ?? null);
    return item;
  }
  private conceptFor(domain:string,term:string,type:Definition['kind']) {
    const name = entityKey(term);
    // Keep existing public URNs stable across upgrades, including references
    // from work items and previously submitted drafts.
    const prior = this.db.prepare(`SELECT concept,json_extract(detail,'$.term') AS term,json_extract(detail,'$.kind') AS kind FROM current_pages
      WHERE domain=? AND status<>'rejected' ORDER BY status IN ('published','certified','deprecated') DESC,seq`)
      .all(domain).find(row=>namespace(row.kind)===namespace(type) && entityKey(String(row.term))===name);
    if (prior) return String(prior.concept);
    const domainId = String(this.db.prepare('SELECT id FROM domains WHERE name=?').get(domain)!.id);
    // Same shape as the shared store: urn:kteam:<scope>:L2:<kind>:<uuid>.
    // Existing concepts keep their legacy id via the lookup above.
    return 'urn:kteam:'+domainId+':L2:'+type+':'+randomUUID();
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
    const concept = this.conceptFor(domain,term,type);
    const drafts = this.db.prepare("SELECT detail FROM current_pages WHERE domain=? AND concept=? AND status IN ('draft','review')")
      .all(domain,concept).map(page);
    const existing = drafts.find(d => d.author === principal && d.kind === type && d.definition === definition
      && d.evidence === evidence && JSON.stringify(d.metric) === JSON.stringify(spec));
    if (existing) return existing;
    if (evidence) {
      verifyTransition(type,'snippet','candidate');
      verifyTransition(type,'candidate','draft');
    }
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
    if ((action==='publish'||action==='submit') && this.conceptFor(domain,item.term,item.kind)!==item.concept) conflict();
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
    verifyTransition(item.kind,item.status,next.status,next);
    if (item.status==='review') verifyTransition('Approval','pending',action==='reject'?'rejected':'approved');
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
    const variants = this.db.prepare(`SELECT COUNT(DISTINCT json_extract(s.content,'$.excerpt')) AS n,
        MAX(CASE WHEN s.source='ossie' AND (json_extract(s.content,'$.excerpt')<>? OR
          json_extract(s.content,'$.kind')<>?) THEN 1 ELSE 0 END) AS differs
      FROM snippets s JOIN sources v ON v.seq=s.source_seq
      WHERE v.domain=? AND s.content IS NOT NULL AND s.relation='defines' AND s.topic IN (?,?) AND v.recorded<=?
      AND NOT EXISTS(SELECT 1 FROM sources n WHERE n.domain=v.domain
        AND n.origin=v.origin AND n.seq>v.seq AND n.recorded<=?)`);
    const results: PackItem[] = [];
    const active=rows.map(page).filter(item=>item.status!=='deprecated' && (item.validUntil===undefined || at<item.validUntil));
    const counts=new Map<string,number>();
    for (const item of active) {
      const key=entityName(item);
      counts.set(key,(counts.get(key)??0)+1);
    }
    for (const item of active) {
      if ((id && item.concept!==id) || !matches(item,q)) continue;
      const evidence=variants.get(item.definition,item.kind,domain,digest(normalize(item.term)),digest(entityKey(item.term)),recorded,recorded);
      const conflict = counts.get(entityName(item))!>1 || !!competing.get(domain,item.concept,recorded,recorded,item.definition,item.kind,
        item.metric?JSON.stringify(item.metric):null)
        || Number(evidence?.n)>1 || !!evidence?.differs;
      const metadata=item.evidence?this.db.prepare(`SELECT s.confidence, json_extract(l.detail,'$.policyVersion') AS policy,
          json_extract(l.detail,'$.collection') AS collection
        FROM snippets s JOIN sources v ON v.seq=s.source_seq LEFT JOIN import_lineage l USING(id)
        WHERE v.domain=? AND s.id=?`).get(domain,item.evidence):undefined;
      results.push({
        id:item.concept, kind:item.kind, term:item.term, definition:item.definition, metric:item.metric,
        status:item.status, version:item.version, validFrom:item.validFrom!, validUntil:item.validUntil,
        confidence:item.evidence?Number(metadata?.confidence??0):1,
        recordedAt:item.recordedAt, source:{approval:item.id,steward:item.steward!,
          ...(metadata?.policy?{policyVersion:String(metadata.policy)}:{}),
          ...(metadata?.collection?{collection:JSON.parse(String(metadata.collection))}:{})},
        conflict, stale:!!item.evidence && !this.currentSource(domain,item.evidence,recorded),
      });
    }
    const rank = (item: PackItem) => Number(entityKey(item.term)===entityKey(q))*4 + Number(!item.stale)*2 + Number(item.kind==='Rule');
    return results.sort((a,b)=>rank(b)-rank(a) || b.recordedAt-a.recordedAt);
  }

  // Decided decisions are formal knowledge: they explain why a definition
  // reads the way it does. Draft/proposed decisions stay private to the
  // review inbox. Superseded decisions remain searchable, explicitly
  // labelled, so the replacement chain can be traced. Domain scoping is
  // the same events-table filter every other read uses; the caller has
  // already resolved the grant to this domain.
  private decisions(domain: string, at: number, recorded: number, q: string,
    definitions: PackItem[]): PackItem[] {
    type Proposal = {id:string;kind:string;concept:string;version:number;status:string;
      principal:string;at:number;proposal?:string;reason?:string;reviewer?:string;
      reviewedAt?:number;replacementId?:string};
    const latest = new Map<string,Proposal>();
    for (const row of this.db.prepare(`SELECT detail FROM events
      WHERE domain=? AND action='collab_proposal' AND at<=? ORDER BY seq`).all(domain,recorded)) {
      const item = JSON.parse(String(row.detail)) as Proposal;
      if (item.kind === 'Decision') latest.set(item.id,item);
    }
    const terms = new Map(definitions.map(item => [item.id,item.term]));
    const replacedBy = new Map<string,string>();
    for (const item of latest.values())
      if (item.replacementId) replacedBy.set(item.id,item.replacementId);
    const replaces = new Map([...replacedBy].map(([prior,next]) => [next,prior]));
    const results: PackItem[] = [];
    for (const item of latest.values()) {
      if (item.status !== 'decided' && item.status !== 'superseded') continue;
      const decidedAt = item.reviewedAt ?? item.at;
      if (decidedAt > at || !item.proposal) continue;
      const term = terms.get(item.concept) ?? '';
      if (!matches({term,definition:item.proposal},q)) continue;
      results.push({
        id:item.id, kind:'Decision', term, definition:item.proposal,
        status:item.status, version:item.version,
        validFrom:decidedAt, recordedAt:decidedAt,
        source:{approval:item.id, steward:item.reviewer ?? owner},
        confidence:1, conflict:false, stale:false,
        decision:{concept:item.concept, conceptVersion:item.version, principal:item.principal,
          ...(item.reason ? {reason:item.reason} : {}),
          ...(replaces.has(item.id) ? {replaces:replaces.get(item.id)} : {}),
          ...(replacedBy.has(item.id) ? {supersededBy:replacedBy.get(item.id)} : {})},
      });
    }
    // Current decisions before superseded ones, newest first within each.
    return results.sort((a,b) =>
      Number(a.status==='superseded')-Number(b.status==='superseded') || b.recordedAt-a.recordedAt);
  }

  answerPack(domain:string,term:string,personal=false) {
    if(personal)this.requireHome(domain);
    else this.requireDomain(domain);
    const at=this.now();
    // Only the authenticated owner's personal preview can consult their other
    // scopes. Token-based tools always use the grant's own search path.
    const domains=personal?this.ownedDomains():[domain];
    const matches=domains.map(scope=>({scope,items:this.formal(scope,at,at,normalize(term))
      .filter(row=>entityKey(row.term)===entityKey(term))}));
    const pack=contextPack(withScopeConflicts(matches.flatMap(m=>m.items)),12000,12000);
    for(const {scope,items} of matches) {
      if(scope!==domain&&!items.length)continue;
      this.log(scope,owner,'answer_context',scope,{versions:pack.items.filter(i=>items.some(row=>row.id===i.id))
        .map(i=>[i.id,i.version]),omitted:pack.omitted});
    }
    return pack;
  }

  // A successor does not rewrite history or take effect before its valid time.
  private history(domain:string,versions:Definition[]) {
    const successors=new Set(this.db.prepare(`SELECT json_extract(e.detail,'$.replaces') AS prior
      FROM revisions r JOIN events e USING(seq) WHERE r.domain=? AND r.valid_from<=?
        AND r.status IN ('published','certified')`).all(domain,this.now()).map(row=>row.prior));
    return versions.map(item=>successors.has(item.id) && (item.status==='certified'||item.status==='published')
      ? {...item,status:'superseded' as const} : item);
  }

  private search(domain:string, principal:string, tool:string, input:Input, usage?:{taskId:string;taskVersion:string}) {
    const get = tool==='ontology_get_concept' || tool==='ontology_get_metric';
    const pack = tool==='ontology_context_pack';
    if (!get && !pack && tool!=='ontology_search') denied();
    fields(input,[get?'id':'query','asOf',...(pack?['budget','tokenBudget']:[]),...(principal===owner?['recordedAt']:[])]);
    const id = get ? text(input.id,'id',200) : undefined;
    const q = get ? '' : query(input.query);
    const at = input.asOf===undefined?this.now():timestamp(input.asOf);
    const recorded = input.recordedAt===undefined?this.now():timestamp(input.recordedAt);
    const definitions = this.formal(domain,at,recorded,q,id);
    // Search and context packs also surface decided decisions so the
    // provenance chain (definition -> approval -> decision) is queryable.
    // get_concept/get_metric stay definition-only by id.
    const items = get ? definitions
      : [...definitions, ...this.decisions(domain,at,recorded,q,
          this.formal(domain,at,recorded,''))];
    const result = pack ? contextPack(items,input.budget,input.tokenBudget) : {items:items.slice(0,50),total:items.length};
    if (get && (!items.length || (items[0]!.kind==='Metric') !== (tool==='ontology_get_metric')))
      throw new KTeamError('ontology_not_found',404);
    this.log(domain,principal,tool,id ?? domain,{...usage,versions:result.items.map(i=>[i.id,i.version])});
    return result;
  }

  private collab(domain:string,principal:string,asOf?:unknown) {
    const now=this.now();
    return new Collaboration(this.db,domain,principal,now,this.formal(domain,asOf===undefined?now:timestamp(asOf),now,''));
  }
  workFilter(domain:string,asOf?:unknown) {
    return this.collab(this.requireDomain(domain),owner,asOf).filter();
  }
  agentFilter(token:string) {
    const grant=this.db.prepare('SELECT domain,id FROM grants JOIN collab_grants USING(id) WHERE hash=? AND revoked IS NULL AND (expires_at IS NULL OR expires_at>?)').get(digest(token),this.now());
    if (!grant) denied();
    return this.collab(String(grant.domain),'agent:'+String(grant.id)).filter();
  }
  collabAdmin(domain:string,action:string,input:Input,facts:CollaborationFacts) {
    this.requireDomain(domain);
    return this.transaction(()=>this.collab(domain,owner,input.asOf).admin(action,input,facts));
  }
  tool(token:string, value:unknown, facts?:CollaborationFacts) {
    const request = record(value);
    fields(request,['tool','input']);
    const tool = text(request.tool,'tool',60);
    const input = record(request.input);
    return this.transaction(() => {
      const grant = this.db.prepare('SELECT id,domain,propose FROM grants WHERE hash=? AND revoked IS NULL AND (expires_at IS NULL OR expires_at>?)').get(digest(token),this.now());
      if (!grant) denied();
      const domain = String(grant.domain), principal = 'agent:'+String(grant.id);
      let usage:{taskId:string;taskVersion:string}|undefined;
      if (needsWork(tool,input)) {
        if (!facts || !this.db.prepare('SELECT id FROM collab_grants WHERE id=?').get(String(grant.id))) denied();
        const collab=this.collab(domain,principal);
        if (tool.startsWith('collab_')) return collab.tool(tool,input,grant.propose===1,facts);
        const {link}=collab.task(facts,text(input.id,'id',200),input.taskId);
        usage={taskId:link.ref,taskVersion:link.workVersion};
      }
      if (tool==='ontology_propose_page' || tool==='ontology_submit_feedback') {
        if (grant.propose!==1) denied();
        if (tool==='ontology_propose_page') {
          fields(input,['term','definition']);
          const item = this.draft(domain,principal,{...input,kind:'Page'});
          return {id:item.id,status:item.status};
        }
        fields(input,['id','comment','taskId']);
        const id = text(input.id,'id',200);
        const version=this.formal(domain,this.now(),this.now(),'',id)[0]?.version;
        if (!version) denied();
        this.log(domain,principal,'feedback',id,{version,...usage,comment:text(input.comment,'comment',2000)});
        return {id};
      }
      if (!usage) return this.search(domain,principal,tool,input);
      const {taskId,...query}=input;
      return this.search(domain,principal,tool,query,usage);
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
    return {id,version:item.version,taskId:ref};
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
      return [{...item,...(ref?{taskId:ref.ref,linkedVersion:ref.version,workChanged:ref.workVersion!==item.version}:{})}];
    });
    this.log(domain,owner,'work',id??domain,{count:items.length});
    return {items,incomplete:facts.incomplete};
  }

  importModel(domain:string, rows:ModelEntry[]) {
    this.requireDomain(domain);
    return this.transaction(() => {
      const bySource=new Map(rows.map(row=>[row.sourceId,row.lineage]));
      const insert=this.db.prepare('INSERT OR IGNORE INTO import_lineage VALUES(?,?)');
      const projection=this.capture(domain,rows.map(({sourceId,signal,lineage}) => ({
        source:'ossie',scope:domain,sourceId,version:digest([signal,lineage]),signals:[signal],occurredAt:this.now(),
      })),snippets=>{
        for (const item of snippets) insert.run(item.id,JSON.stringify(bySource.get(item.sourceId)));
      });
      const review=this.importQueue(domain);
      const conflicts=new Set(review.filter(row=>row.conflict).map(row=>entityKey(row.term)));
      const candidates=projection.candidates.map(row=>conflicts.has(entityKey(row.term))?
        {...row,conflict:true,suggestion:undefined}:row);
      return {...projection,candidates,conflicts:conflicts.size};
    });
  }

  // Re-evaluate links against the current approved version rather than
  // trusting a vendor concept ID or writing to formal definitions on import.
  private importQueue(domain:string) {
    const now=this.now();
    const formal=this.formal(domain,now,now,'');
    const snippets=storedSnippets(this.db,domain);
    const competing=new Set(candidates(snippets).filter(c=>c.conflict).map(c=>entityKey(c.term)));
    const sources=this.db.prepare('SELECT detail FROM import_lineage WHERE id=?');
    return snippets.flatMap(row=>{
      if (row.source!=='ossie') return [];
      const source=sources.get(row.id);
      const lineage:ModelEntry['lineage']|undefined=source && JSON.parse(String(source.detail));
      const match=formal.filter(item=>namespace(item.kind)===namespace(row.kind) && entityKey(item.term)===entityKey(row.term));
      const [first]=match;
      const conflict=competing.has(entityKey(row.term)) || match.length>1 ||
        !!first && (first.kind!==row.kind || first.definition!==row.excerpt || first.conflict);
      return [{id:row.id,sourceId:row.sourceId,version:row.version,term:row.term,kind:row.kind,status:'candidate',
        occurredAt:row.occurredAt,lineage,conflict,
        ...(match.length===1 && first?.kind===row.kind?{concept:first.id}:{})}];
    }).sort((a,b)=>Number(b.conflict)-Number(a.conflict) || a.id.localeCompare(b.id));
  }

  admin(value:unknown):unknown {
    const request = record(value);
    const {action,domain:raw,...input} = request;
    if (action === 'domains') {
      fields(request,['action']);
      return {domains:this.ownedDomains()};
    }
    if (action==='home'||action==='home-map') {
      if ('domain' in request) invalid();
      return this.home(action,input);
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
          fields(input,['propose','collab','expiresAt']);
          if (input.collab!==undefined && typeof input.collab!=='boolean') invalid();
          if (typeof input.propose !== 'boolean') invalid();
          // Optional deadline (Unix ms), same contract as the shared store.
          // Omitted means no expiry, matching grants issued before this field.
          const expiresAt=input.expiresAt===undefined?null:timestamp(input.expiresAt);
          if (expiresAt!==null && expiresAt<=this.now()) invalid();
          const token = randomBytes(32).toString('hex'), id = randomUUID();
          this.db.prepare('INSERT INTO grants VALUES(?,?,?,?,NULL,?)').run(id,domain,digest(token),Number(input.propose),expiresAt);
          if (input.collab) this.db.prepare('INSERT INTO collab_grants VALUES(?)').run(id);
          this.log(domain,owner,action,id,{propose:input.propose,collab:input.collab===true,expiresAt});
          return {id,token,expiresAt};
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
        case 'import-review': {
          fields(input,['offset','conflictsOnly']);
          const {offset=0,conflictsOnly=false}=input;
          if (typeof offset!=='number' || !Number.isSafeInteger(offset) || offset<0 || typeof conflictsOnly!=='boolean') invalid();
          const queue=this.importQueue(domain).filter(item=>!conflictsOnly || item.conflict);
          this.log(domain,owner,action,domain,{offset,conflictsOnly});
          return {items:queue.slice(offset,offset+40),total:queue.length};
        }
        case 'list': {
          fields(input,['query','offset']);
          const q = query(input.query ?? '');
          const offset = input.offset ?? 0;
          if (typeof offset!=='number' || !Number.isSafeInteger(offset) || offset<0) invalid();
          const {items,current,candidates:groups}=this.listing(domain,q);
          this.log(domain,owner,action,domain,{offset});
          const end = offset+40;
          return {items:this.history(domain,items.slice(offset,end)),current:current.slice(offset,end),candidates:groups.slice(offset,end),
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
          // Rejected definitions are private, traceable snippets, never a
          // source for automated promotion or an Agent's formal search.
          const conflicts=this.db.prepare(`SELECT detail FROM rejected_snippets WHERE domain=? AND concept=?
            ORDER BY seq DESC LIMIT 50`).all(domain,timeline[0]!.concept).map(page).map(row=>({
              kind:'Snippet',source:row.id,revision:row.revision,at:row.recordedAt,conflict:true,
              evidence:row.evidence,reason:row.reason,...(row.evidence?{referenceOnly:true}:{excerpt:row.definition}),
            }));
          return {timeline:this.history(domain,timeline),evidence,conflicts};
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
