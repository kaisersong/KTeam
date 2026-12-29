import {communicationReader,ownerProfile} from './communication.js';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {fields,KTeamError,record,text} from '../errors.js';
import {digest} from './evidence.js';
import {ingestSource} from './relation-mcp.js';
import {pullRelations,retry} from './relation-pull.js';
import {personName} from './relation-people.js';
import {yunzhijiaProfile} from './yunzhijia.js';
import {reviewSources} from './relation-review.js';
import {recheckLinked} from './relation-read.js';
import {day,sourceIdentity,type Connectors} from './relation-source.js';
import {changed,denied,invalid,relationFile,RelationStore,type Feed} from './relation-store.js';
import {sourceNames,type FeedStatus,type PullSource,type RelationResponse,type RelationSnapshot} from './relation-types.js';

function graphPage(graph:RelationSnapshot,page:number){
  // Keep every transport frame below the semantic client's bounded response size.
  const {topics,sources,links,groupNames,network}=graph;
  const width=[3500,13000,32000,1800,1800,14000] as const;
  const pages=Math.max(1,Math.ceil(topics.length/width[0]),Math.ceil(sources.length/width[1]),
    Math.ceil(links.length/width[2]),Math.ceil((groupNames?.length??0)/width[3]),
    Math.ceil((network?.names.length??0)/width[4]),Math.ceil((network?.ties.length??0)/width[5]));
  if(page>=pages)throw invalid();
  const slice=<T>(items:T[],size:number)=>items.slice(page*size,(page+1)*size);
  return {page,more:page+1<pages,graph:{topics:slice(topics,width[0]),sources:slice(sources,width[1]),
    links:slice(links,width[2]),...groupNames?{groupNames:slice(groupNames,width[3])}:{},
    ...network?{network:{owner:network.owner,names:slice(network.names,width[4]),ties:slice(network.ties,width[5])}}:{}}};
}

export class RelationService{
  private db?:RelationStore;
  private timer?:NodeJS.Timeout;
  private stopped=false;
  private readonly lifetime=new AbortController();
  private readonly active=new Map<string,{controller:AbortController;done:Promise<void>}>();
  private cache?:{version:string;graph:RelationSnapshot};
  constructor(private readonly root:string,private readonly connector:Connectors,
    private readonly paused=()=>false,private readonly now=Date.now){}
  private existing(){
    if(this.stopped)throw denied();
    if(!this.db&&!existsSync(join(this.root,relationFile)))return;
    return this.open();
  }
  private open(){
    if(this.stopped)throw denied();
    return this.db??=new RelationStore(this.root);
  }
  start(){
    if(this.stopped)return;
    // Do not create a store, initialize connectors or call third parties on a
    // workspace that has never enabled this feature.
    if(existsSync(join(this.root,relationFile)))this.schedule(3000);
  }
  private schedule(delay?:number){
    clearTimeout(this.timer);
    if(this.stopped)return;
    let due=delay;
    if(due===undefined){
      const enabled=this.existing()?.feeds().filter(f=>f.enabled&&f.provider!=='mcp'&&!this.active.has(f.id));
      if(!enabled?.length)return;
      due=Math.min(...enabled.map(f=>f.next))-this.now();
    }
    this.timer=setTimeout(()=>{
      try{
        if(this.stopped)return;
        if(this.paused()){this.schedule(60000);return;}
        const store=this.existing();
        if(store)for(const feed of store.feeds()){
          if(feed.provider!=='mcp'&&feed.enabled&&feed.next<=this.now())this.run(feed);
        }
        this.schedule();
      }catch{this.schedule(retry);}
    },Math.max(1000,Math.min(30*60_000,due))).unref();
  }
  private run(feed:Feed){
    if(this.stopped||this.active.has(feed.id))return;
    if(this.paused())throw new KTeamError('work_paused',409);
    const store=this.open(),controller=new AbortController();
    const signal=AbortSignal.any([controller.signal,this.lifetime.signal,AbortSignal.timeout(60*60_000)]);
    const done=pullRelations(store,feed,this.connector,signal,this.now,this.paused).catch(error=>{
      if(this.stopped||controller.signal.aborted)return;
      const now=this.now(),code=error instanceof KTeamError?error.code:'';
      const issue=code==='work_paused'?'paused':['ontology_source_changed','yzj_login_required'].includes(code)?'account':'unavailable';
      store.finish(feed,now,feed.through,issue,now+retry);
    }).finally(()=>{
      if(this.active.get(feed.id)?.controller===controller)this.active.delete(feed.id);
      this.schedule();
    });
    this.active.set(feed.id,{controller,done});
    void done.catch(()=>{if(!this.stopped)this.schedule(retry);});
  }
  async settle(){await Promise.allSettled([...this.active.values()].map(r=>r.done));}
  close(){
    this.stopped=true;
    clearTimeout(this.timer);
    this.lifetime.abort();
    this.db?.close();
    this.db=undefined;
    this.cache=undefined;
  }
  grant(input:Record<string,unknown>){
    fields(input,['label']);
    return this.open().grant(text(input.label,'label',48).trim(),this.now());
  }
  ingest(token:string,input:unknown){
    const db=this.existing();
    if(!db||this.paused())throw denied();
    return ingestSource(db,token,input,this.now());
  }
  private identity(provider:PullSource){
    return sourceIdentity(this.connector,provider,AbortSignal.any([this.lifetime.signal,AbortSignal.timeout(15000)]));
  }
  private async authorize(feed:Feed){
    if(feed.provider==='mcp')return;
    let account:string;
    let owner:string|undefined;
    try{
      if(feed.provider==='yzj'){
        const profile=await yunzhijiaProfile(this.connector,AbortSignal.any([this.lifetime.signal,AbortSignal.timeout(15000)]));
        account=profile.account;
        owner=personName(profile.name,profile.id);
      }else account=await this.identity(feed.provider);
    }
    catch{throw new KTeamError('ontology_connector_required',403);}
    if(account!==feed.account)throw new KTeamError('ontology_account_changed',403);
    return owner;
  }
  private async change(input:Record<string,unknown>){
    const {operation,provider,id,revision}=input;
    if(operation==='enable'&&typeof provider==='string'&&Object.hasOwn(sourceNames,provider)){
      fields(input,['operation','provider','revision']);
      if(revision!==0)throw changed();
      if(this.paused())throw new KTeamError('work_paused',409);
      const which=provider as PullSource;
      const account=await this.identity(which).catch(()=>{throw new KTeamError('ontology_connector_required',403);});
      const now=this.now();
      const start=Math.floor((now+8*3600000)/day)*day-8*3600000-179*day;
      const feed=this.open().transaction(()=>this.open().add(which,account,start,now));
      this.run(feed);
      return;
    }
    fields(input,['operation','id','revision']);
    if(typeof id!=='string'||typeof revision!=='number'||!Number.isSafeInteger(revision))throw invalid();
    const db=this.existing();
    if(!db)throw denied();
    const current=db.byId(id);
    if(current.revision!==revision)throw changed();
    if(operation==='enable'||operation==='refresh'){
      if(current.provider==='mcp'||operation==='refresh'&&!current.enabled)throw denied();
      if(this.paused())throw new KTeamError('work_paused',409);
      await this.authorize(current);
      if(operation==='enable')db.control(id,revision,'enable',this.now());
      else db.check(current);
      this.run(db.byId(id));
    }else if(operation==='pause'||operation==='revoke'){
      db.control(id,revision,operation,this.now());
      this.active.get(id)?.controller.abort();
      this.cache=undefined;
      this.schedule();
    }else throw invalid();
  }
  async recheck(key:{sourceId:string;version:string},signal:AbortSignal){
    const store=this.existing();
    return !!store&&recheckLinked(store,key,this.connector,signal,this.paused);
  }
  async review(term:string,version:string,signal:AbortSignal){
    if(this.paused())throw new KTeamError('work_paused',409);
    const status=await this.request({operation:'status'});
    if(status.version!==version)throw changed();
    const store=this.existing();
    if(!store)throw denied();
    const feeds=status.feeds.filter(f=>f.enabled&&f.provider!=='mcp'&&f.issue!=='account').map(f=>store.byId(f.id));
    return reviewSources(store,feeds,term,this.connector,signal,this.paused);
  }
  // The daily scanner has just authenticated the source. Bind its capability
  // to this exact visible generation and discard it on pause, change or logout.
  communication(account:string){
    if(this.paused()||this.stopped)return;
    const db=this.existing(),feed=db?.feeds().find(f=>f.enabled&&f.provider==='yzj'&&f.account===account&&!f.issue);
    if(!db||!feed)return;
    const read=communicationReader(db.db,feed,this.now());
    const current=()=>!this.paused()&&!this.stopped&&db.feeds().some(f=>f.id===feed.id&&f.enabled&&!f.issue&&
      f.account===account&&f.generation===feed.generation&&f.revision===feed.revision);
    return {read:(query:Parameters<typeof read>[0])=>current()?read(query):undefined,current,
      revision:digest([feed.id,feed.revision,feed.generation])};
  }
  async request(value:unknown):Promise<RelationResponse>{
    const input=record(value);
    const {operation='read'}=input;
    if(operation==='read'||operation==='status')fields(input,operation==='read'?['operation','page','since']:['operation']);
    else await this.change(input);
    const {page=0,since}=input;
    if(typeof page!=='number'||!Number.isSafeInteger(page)||page<0||since!==undefined&&typeof since!=='string'||page>0&&!since)throw invalid();
    const db=this.existing();
    if(!db)return {feeds:[],version:'empty'};
    const available:Feed[]=[],feeds:FeedStatus[]=[];
    const candidates=db.feeds();
    const permissions=await Promise.all(candidates.map(f=>this.authorize(f).then(owner=>({owner}),()=>undefined)));
    let owner:string|undefined;
    this.lifetime.signal.throwIfAborted();
    for(const [i,feed]of candidates.entries()){
      const f=db.byId(feed.id);
      if(f.revision!==feed.revision)throw changed();
      if(permissions[i]){
        if(f.provider==='yzj')owner=permissions[i]!.owner;
        available.push(f);
        const status=db.status(f,this.active.has(f.id));
        if(f.provider==='yzj'&&f.enabled&&!this.paused()&&!f.issue)status.communication=ownerProfile(db.db,f,this.now());
        if(this.paused()&&status.enabled&&f.provider!=='mcp')status.issue='paused';
        feeds.push(status);
      }else{
        feeds.push({id:f.id,label:f.label,provider:f.provider,revision:f.revision,enabled:!!f.enabled,
          from:0,last:0,next:0,through:0,running:false,groups:0,blocked:0,messages:0,meetings:0,documents:0,issue:'account'});
      }
    }
    const version=digest([owner,available.map(f=>[f.id,f.generation])]);
    if(this.cache?.version!==version)this.cache=undefined;
    if(page&&since!==version)throw changed();
    if(operation!=='read'||!page&&since===version)return {feeds,version};
    const snapshot=this.cache??={version,graph:db.snapshot(available,owner)};
    return {feeds,version,...graphPage(snapshot.graph,page)};
  }
}
