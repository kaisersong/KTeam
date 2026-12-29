import {nebulaGraph} from './nebula.js';
import {homePage,homeMap,homeQuery} from './home.js';
import {needsWork} from './collab.js';
import type {WorkReference} from './collab-projection.js';
import {randomUUID} from 'node:crypto';
import {buildTimeline,indexTopics,invalidReferences,withKnowledge,guardAnswer,type TopicIndex} from './timeline.js';
import {join} from 'node:path';
import {configuredKnowledge,type PostgreSQLKnowledge} from './postgres-host.js';
import {digest,type Snippet} from './evidence.js';
import type {Answer} from './ask.js';
import type {QuestionCatalog} from './question-plan.js';
import {fields, KTeamError, record, text} from '../errors.js';
import type {Connectors} from './relation-source.js';
import {RelationService} from './relation-service.js';
import type {PackItem,ScanSummary} from './types.js';
import {OntologyStore} from './store.js';
import type {WorkFacts} from '../service/work-facts.js';
import {collectYunzhijia, yunzhijiaGroups, type YunzhijiaRange} from './yunzhijia.js';

type ActiveScan = Pick<Awaited<ReturnType<typeof collectYunzhijia>>,'verify'|'readBatch'|'partial'> & {
  id:string;domain:string;personal:boolean;index:TopicIndex;controller:AbortController;catalog?:QuestionCatalog;
};

export class OntologyHost {
  private store?: OntologyStore;
  private readonly lifetime = new AbortController();
  private scan?: AbortController;
  private preview?: ActiveScan;
  private reading = false;
  private expiry?: NodeJS.Timeout;
  private readonly relations?:RelationService;
  constructor(private readonly root:string, private readonly connector:Connectors, private readonly work:Pick<WorkFacts,'list'>&Partial<Pick<WorkFacts,'ontology'>>,
    private readonly answer?:Answer, private readonly shared:PostgreSQLKnowledge|undefined=configuredKnowledge(),paused?:()=>boolean) {
    if(!shared)this.relations=new RelationService(root,connector,paused);
  }
  communication(account:string){return this.relations?.communication(account);}
  start(){this.relations?.start();}
  private get knowledge() {
    this.lifetime.signal.throwIfAborted();
    if (this.store) return this.store;
    // A managed workspace caches private source links separately. No grants,
    // definitions or agent credentials from an offline workspace carry over.
    const root=this.shared?join(this.root,'ontology-'+digest([this.shared.tenant,this.shared.domain])):this.root;
    const store=new OntologyStore(root);
    try {
      if (this.shared) store.admin({action:'create',domain:this.shared.domain});
      return this.store=store;
    } catch(error) { store.close(); throw error; }
  }
  close() {
    this.lifetime.abort();
    this.relations?.close();
    this.scan?.abort();
    this.clear();
    this.store?.close();
  }
  private clear() {
    clearTimeout(this.expiry);
    this.preview?.controller.abort(new KTeamError('ontology_source_changed',409));
    this.preview = undefined;
  }
  private async inspect(domain:string,action:'timeline'|'ask'|'clear',input:Record<string,unknown>) {
    fields(input,action==='clear'?['previewId']:action==='ask'?['previewId','term','question']:['previewId','term']);
    const current = this.preview;
    if (!current || domain!==current.domain || input.previewId!==current.id)
      throw new KTeamError('ontology_source_changed',409);
    if (action==='clear') { this.clear(); return {cleared:true}; }
    if (this.reading) throw new KTeamError('ontology_scan_busy',409);
    const question = action==='ask'?text(input.question,'question',1000).trim():'';
    const term = action==='ask' && input.term===undefined?undefined:text(input.term,'term',80);
    this.reading = true;
    try {
      const signal = AbortSignal.any([current.controller.signal,AbortSignal.timeout(180000)]);
      const load = async()=>{
        const t=await buildTimeline(current.index,term,question,current.partial,current.readBatch,signal,current.catalog);
        return withKnowledge(t,this.shared?await this.shared.pack(t.term):this.knowledge.answerPack(domain,t.term,current.personal));
      };
      const timeline = await load();
      signal.throwIfAborted();
      if (action==='timeline') return timeline;
      if (!this.answer) throw new KTeamError('ontology_assistant_unavailable',409);
      // Imported database structures require a separately approved local chain.
      if (timeline.official?.some(i=>i.source.policyVersion==='import-structure-v1' || i.source.collection))
        throw new KTeamError('ontology_requires_local_model',403);
      const completion=await this.answer(timeline,question,signal);
      const answer=guardAnswer(typeof completion==='string'?completion:completion.answer,timeline);
      signal.throwIfAborted();
      // The model may have taken long enough for a revocation, withdrawal or
      // account switch. Only release its answer against the original versions.
      const fresh = await load();
      signal.throwIfAborted();
      if (JSON.stringify(fresh)!==JSON.stringify(timeline)) throw new KTeamError('ontology_source_changed',409);
      const invalidRefs=typeof completion==='string'?invalidReferences(answer,timeline):completion.invalidRefs;
      return {answer,timeline,invalidRefs,...(typeof completion!=='string'&&completion.usage?{usage:completion.usage}:{})};
    } finally { this.reading = false; }
  }
  private async collaboration(filter:(ref:WorkReference)=>boolean) {
    if (!this.work.ontology) throw new KTeamError('ontology_work_unavailable',409);
    return this.work.ontology(filter);
  }
  tool(header:string|undefined, value:unknown) {
    const match = /^Ontology ([0-9a-f]{64})$/.exec(header ?? '');
    if (!match) throw new KTeamError('ontology_access_denied',401);
    const token=match[1]!,request=record(value);
    if(request.tool==='ontology_ingest'){
      fields(request,['tool','input']);
      if(!this.relations)throw new KTeamError('ontology_access_denied',403);
      return this.relations.ingest(token,request.input);
    }
    if (this.shared) {
      fields(request,['tool','input']);
      return this.shared.tool(token,text(request.tool,'tool',60),record(request.input));
    }
    if (needsWork(request.tool,request.input))
      return this.collaboration(this.knowledge.agentFilter(token)).then(facts=>this.knowledge.tool(token,value,facts));
    return this.knowledge.tool(token,value);
  }
  async admin(value:unknown) {
    const {action,domain,...input} = record(value);
    this.lifetime.signal.throwIfAborted();
    if(action==='relations'||action==='source-grant'){
      if('domain' in record(value)||!this.relations)throw new KTeamError('ontology_access_denied',403);
      return action==='relations'?this.relations.request(input):this.relations.grant(input);
    }
    if (this.shared) {
      if (action==='home'||action==='home-map') {
        if ('domain' in record(value)) throw new KTeamError('ontology_access_denied',403);
        if (action==='home-map') fields(input,[]);
        const options=homeQuery(input);
        const domain=this.shared.domain;
        // Managed users must never fall back to the offline owner store.
        const read=async(query:string)=>await this.shared!.read('ontology_search',{query}) as {items:PackItem[];total:number};
        const first=await read('');
        const {items,total}=first.total>first.items.length&&options.query?await read(options.query):first;
        this.lifetime.signal.throwIfAborted();
        const scopes=[{domain,items:[],current:items,candidates:[]}];
        const limited=total>items.length;
        return action==='home-map'?{...homeMap(scopes,limited),shared:true}:homePage(scopes,{domain,shared:true,limited},options);
      }
      if (action==='domains') {
        fields(record(value),['action']);
        return {domains:[this.shared.domain],shared:true};
      }
      if (domain!==this.shared.domain) throw new KTeamError('ontology_access_denied',403);
      if (action==='search' || action==='context')
        return this.shared.read(action==='search'?'ontology_search':'ontology_context_pack',input);
      if (action==='list') {
        fields(input,['offset','query']);
        const {offset=0,query=''}=input;
        if (typeof offset!=='number' || !Number.isSafeInteger(offset) || offset<0)
          throw new KTeamError('ontology_invalid_input');
        const {items,total}=await this.shared.read('ontology_search',{query}) as {items:PackItem[];total:number};
        return {shared:true,items:[],current:items.slice(offset,offset+40),candidates:[],truncated:items.length>offset+40,limited:total>items.length};
      }
      // Publication and grants use the shared store's scoped administration path.
      if (typeof action!=='string' || !['scan','home-scan','groups','timeline','ask','clear'].includes(action))
        throw new KTeamError('ontology_managed_domain',403);
    }
    if (action==='timeline' || action==='ask' || action==='clear')
      return this.inspect(this.knowledge.requireDomain(domain),action,input);
    if (action==='groups') {
      fields(input,[]);
      const name = this.knowledge.requireDomain(domain);
      const groups = await yunzhijiaGroups(this.connector,AbortSignal.timeout(30000));
      this.knowledge.recordGroupRead(name);
      return {groups};
    }
    if (action==='link-definition')
      return this.knowledge.collabAdmin(this.knowledge.requireDomain(domain),action,input,{items:[],incomplete:false});
    if (action==='graph' || action==='collab-inbox' || action==='collab-review') {
      const name=this.knowledge.requireDomain(domain);
      const facts=await this.collaboration(this.knowledge.workFilter(name,input.asOf));
      return this.knowledge.collabAdmin(name,action,input,facts);
    }
    if (action==='work' || action==='link-work') {
      const name = this.knowledge.requireDomain(domain);
      fields(input,action==='work'?['id']:['id','expectedVersion','workId','roomId','version']);
      const facts = await this.work.list();
      if (action==='link-work') {
        const match = facts.items.find(row=>row.roomId===input.roomId && row.id===input.workId && row.version===input.version);
        if (!match) throw new KTeamError('work_fact_changed',409);
        return this.knowledge.linkWork(name,text(input.id,'id'),input.expectedVersion,match);
      }
      return this.knowledge.work(name,facts,input.id===undefined?undefined:text(input.id,'id'));
    }
    if (action==='scan'||action==='home-scan'||action==='review-topic') {
      const personal=action!=='scan'&&!this.shared;
      const name = personal?this.knowledge.requireHome(domain):this.knowledge.requireDomain(domain);
      if (this.scan) throw new KTeamError('ontology_scan_busy',409);
      this.clear();
      this.scan = new AbortController();
      const signal = AbortSignal.any([this.scan.signal,AbortSignal.timeout(240000)]);
      try {
        const {includeNebula,...range}=input;
        if(includeNebula!==undefined && typeof includeNebula!=='boolean')throw new KTeamError('ontology_invalid_input',400);
        const subject=action==='review-topic'?text(input.term,'term',80):undefined;
        if(subject)fields(input,['term','since']);
        const result = subject
          ?await this.relations!.review(subject,text(input.since,'since',64),signal)
          :await collectYunzhijia(range as YunzhijiaRange,this.connector,signal);
        signal.throwIfAborted();
        let snippets:Snippet[] = [];
        const projection = this.knowledge.observe(name,result.account,result.records,rows=>{snippets=rows;},subject);
        if (this.shared) {
          await this.shared.ingest(projection.candidates);
          signal.throwIfAborted();
        }
        const index = indexTopics(result.records,snippets,projection.candidates);
        const previewId = randomUUID();
        this.preview = {domain:name,personal,id:previewId,index,controller:new AbortController(),
          catalog:'catalog' in result?result.catalog:undefined,
          verify:result.verify,readBatch:result.readBatch,partial:result.partial};
        this.expiry = setTimeout(()=>this.clear(),30*60*1000).unref();
        const summary: ScanSummary = {
          messages:result.records.filter(r=>r.kind==='message').length,
          meetings:result.records.filter(r=>r.kind==='meeting').length,
          minutes:result.stats.minutes,links:projection.links,evidence:projection.evidence,
        };
        const nebula=includeNebula?nebulaGraph(index):undefined;
        const graph=nebula&&Buffer.byteLength(JSON.stringify(nebula))>4000000?{nebulaLimited:true}:{nebula};
        return {...projection,previewId,partial:result.partial,stats:result.stats,summary,...graph};
      } finally { this.scan = undefined; }
    }
    if (action==='ossie-zip') {
      const name=this.knowledge.requireDomain(domain);
      fields(input,['archive','snapshot']);
      const {modelEntries,readModelArchive}=await import('./ossie.js');
      const encoded=text(input.archive,'archive',240000);
      const data=Buffer.from(encoded,'base64');
      if (encoded!==data.toString('base64')) throw new KTeamError('ontology_ossie_invalid');
      const rows=modelEntries(readModelArchive(data));
      if (input.snapshot!==undefined) {
        const {collectionReceipt}=await import('./collection.js');
        const receipt=collectionReceipt(this.root,input.snapshot);
        for (const row of rows) row.lineage.collection=receipt;
      }
      return this.knowledge.importModel(name,rows);
    }
    if (action==='ossie') {
      const name = this.knowledge.requireDomain(domain);
      fields(input,['semantic_model','ontology','mapping']);
      const {modelEntries} = await import('./ossie.js');
      return this.knowledge.importModel(name,modelEntries({
        semantic_model:text(input.semantic_model,'semantic_model',180000),
        ontology:text(input.ontology,'ontology',180000), mapping:text(input.mapping,'mapping',180000),
      }));
    }
    if (action==='draft' || action==='submit' || action==='publish') {
      const name=this.knowledge.requireDomain(domain);
      const source=this.knowledge.cloudSource(name,action,input);
      if (source) {
        const signal=AbortSignal.any([this.lifetime.signal,AbortSignal.timeout(180000)]);
        if(action!=='draft'&&await this.relations?.recheck(source,signal)){
          this.knowledge.requireHome(name);
        }else{
          const preview=this.preview;
          if (!preview || preview.domain!==name) throw new KTeamError('ontology_source_changed',409);
          await preview.verify(source.sourceId,source.version,signal);
          if (this.preview!==preview) throw new KTeamError('ontology_source_changed',409);
        }
      }
    }
    return this.knowledge.admin(value);
  }
}
