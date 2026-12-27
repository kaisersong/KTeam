import {randomUUID} from 'node:crypto';
import {buildTimeline,indexTopics,invalidReferences,type TopicIndex} from './timeline.js';
import type {Snippet} from './evidence.js';
import type {Answer} from './ask.js';
import {fields, KTeamError, record, text} from '../errors.js';
import type {EnterpriseConnectors} from '../service/enterprise-connectors.js';
import type {ScanSummary} from './types.js';
import {OntologyStore} from './store.js';
import type {WorkFacts} from '../service/work-facts.js';
import {collectYunzhijia, yunzhijiaGroups, type YunzhijiaRange} from './yunzhijia.js';

type ActiveScan = Pick<Awaited<ReturnType<typeof collectYunzhijia>>,'verify'|'readBatch'|'partial'> & {
  id:string;domain:string;index:TopicIndex;controller:AbortController;
};

export class OntologyHost {
  private store?: OntologyStore;
  private readonly lifetime = new AbortController();
  private scan?: AbortController;
  private preview?: ActiveScan;
  private reading = false;
  private expiry?: NodeJS.Timeout;
  constructor(private readonly root:string, private readonly connector:Pick<EnterpriseConnectors,'dailyYzj'>, private readonly work:Pick<WorkFacts,'list'>,
    private readonly answer?:Answer) {}
  private get knowledge() {
    this.lifetime.signal.throwIfAborted();
    return this.store ??= new OntologyStore(this.root);
  }
  close() {
    this.lifetime.abort();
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
      const load = ()=>buildTimeline(current.index,term,question,current.partial,current.readBatch,signal);
      const timeline = await load();
      signal.throwIfAborted();
      if (action==='timeline') return timeline;
      if (!this.answer) throw new KTeamError('ontology_assistant_unavailable',409);
      const answer = await this.answer(timeline,question,signal);
      signal.throwIfAborted();
      // The model may have taken long enough for a revocation, withdrawal or
      // account switch. Only release its answer against the original versions.
      await load();
      signal.throwIfAborted();
      return {answer,timeline,invalidRefs:invalidReferences(answer,timeline)};
    } finally { this.reading = false; }
  }
  tool(header:string|undefined, value:unknown) {
    const match = /^Ontology ([0-9a-f]{64})$/.exec(header ?? '');
    if (!match) throw new KTeamError('ontology_access_denied',401);
    return this.knowledge.tool(match[1]!,value);
  }
  async admin(value:unknown) {
    const {action,domain,...input} = record(value);
    if (action==='timeline' || action==='ask' || action==='clear')
      return this.inspect(this.knowledge.requireDomain(domain),action,input);
    if (action==='groups') {
      fields(input,[]);
      const name = this.knowledge.requireDomain(domain);
      const groups = await yunzhijiaGroups(this.connector,AbortSignal.timeout(30000));
      this.knowledge.recordGroupRead(name);
      return {groups};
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
    if (action==='scan') {
      const name = this.knowledge.requireDomain(domain);
      if (this.scan) throw new KTeamError('ontology_scan_busy',409);
      this.clear();
      this.scan = new AbortController();
      const signal = AbortSignal.any([this.scan.signal,AbortSignal.timeout(240000)]);
      try {
        const result = await collectYunzhijia(input as YunzhijiaRange,this.connector,signal);
        signal.throwIfAborted();
        let snippets:Snippet[] = [];
        const projection = this.knowledge.observe(name,result.account,result.records,rows=>{snippets=rows;});
        const index = indexTopics(result.records,snippets,projection.candidates);
        const previewId = randomUUID();
        this.preview = {domain:name,id:previewId,index,controller:new AbortController(),
          verify:result.verify,readBatch:result.readBatch,partial:result.partial};
        this.expiry = setTimeout(()=>this.clear(),30*60*1000).unref();
        const summary: ScanSummary = {
          messages:result.records.filter(r=>r.kind==='message').length,
          meetings:result.records.filter(r=>r.kind==='meeting').length,
          minutes:result.stats.minutes,links:projection.links,evidence:projection.evidence,
        };
        return {...projection,previewId,partial:result.partial,stats:result.stats,summary};
      } finally { this.scan = undefined; }
    }
    if (action==='ossie') {
      const name = this.knowledge.requireDomain(domain);
      fields(input,['semantic_model','ontology','mapping']);
      const {ossieCandidates} = await import('./ossie.js');
      return this.knowledge.importModel(name,ossieCandidates({
        semantic_model:text(input.semantic_model,'semantic_model',180000),
        ontology:text(input.ontology,'ontology',180000), mapping:text(input.mapping,'mapping',180000),
      }));
    }
    if (action==='draft' || action==='submit' || action==='publish') {
      const name=this.knowledge.requireDomain(domain);
      const source=this.knowledge.cloudSource(name,action,input);
      if (source) {
        const preview=this.preview;
        if (!preview || preview.domain!==name) throw new KTeamError('ontology_source_changed',409);
        await preview.verify(source.sourceId,source.version,AbortSignal.any([this.lifetime.signal,AbortSignal.timeout(30000)]));
        if (this.preview!==preview) throw new KTeamError('ontology_source_changed',409);
      }
    }
    return this.knowledge.admin(value);
  }
}
