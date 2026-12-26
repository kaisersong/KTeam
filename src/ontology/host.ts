import {fields, KTeamError, record, text} from '../errors.js';
import type {EnterpriseConnectors} from '../service/enterprise-connectors.js';
import type {ScanSummary} from './types.js';
import {OntologyStore} from './store.js';
import type {WorkFacts} from '../service/work-facts.js';
import {collectYunzhijia, yunzhijiaGroups, type YunzhijiaRange} from './yunzhijia.js';

export class OntologyHost {
  private store?: OntologyStore;
  private readonly lifetime = new AbortController();
  private scan?: AbortController;
  private preview?: {domain:string;verify:(id:string,version:string,signal:AbortSignal)=>Promise<void>};
  private expiry?: NodeJS.Timeout;
  constructor(private readonly root:string, private readonly connector:Pick<EnterpriseConnectors,'dailyYzj'>, private readonly work:Pick<WorkFacts,'list'>) {}
  private get knowledge() {
    this.lifetime.signal.throwIfAborted();
    return this.store ??= new OntologyStore(this.root);
  }
  close() {
    this.lifetime.abort();
    this.scan?.abort();
    clearTimeout(this.expiry);
    this.preview = undefined;
    this.store?.close();
  }
  tool(header:string|undefined, value:unknown) {
    const match = /^Ontology ([0-9a-f]{64})$/.exec(header ?? '');
    if (!match) throw new KTeamError('ontology_access_denied',401);
    return this.knowledge.tool(match[1]!,value);
  }
  async admin(value:unknown) {
    const {action,domain,...input} = record(value);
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
      clearTimeout(this.expiry);
      this.preview = undefined;
      this.scan = new AbortController();
      const signal = AbortSignal.any([this.scan.signal,AbortSignal.timeout(240000)]);
      try {
        const result = await collectYunzhijia(input as YunzhijiaRange,this.connector,signal);
        signal.throwIfAborted();
        const projection = this.knowledge.observe(name,result.account,result.records);
        this.preview = {domain:name,verify:result.verify};
        this.expiry = setTimeout(()=>{this.preview=undefined;},30*60*1000).unref();
        const summary: ScanSummary = {
          messages:result.records.filter(r=>r.kind==='message').length,
          meetings:result.records.filter(r=>r.kind==='meeting').length,
          minutes:result.stats.minutes,links:projection.links,evidence:projection.evidence,
        };
        return {...projection,partial:result.partial,stats:result.stats,summary};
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
