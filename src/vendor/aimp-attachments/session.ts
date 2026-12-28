import {existsSync,mkdirSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {canonical,check,digest,edges,hash,hex32,hex64,idOf,keyOf,keys,formats,lifetime,maxBytes,Rejected,safeText,slots,
  tickets,validateCard,validateGrid,type Card,type Edge,type Grid,type Kind,type Lease,type Packet,type Peer,type Peers,type Review,
  type Route,type Slot,type Ticket,type Turn} from "./contract.js";
import {decodeLetter,validateLetter,certificate,load,publicCert,random,save,thread,unwrap,wrap,controlIdentity,submitControl,type ControlIdentity,
  type WireEnvelope,type Stage} from "./wire.js";
import {analysisInstruction,authorInstruction,composeSample,extract,SampleError,sampleHint,sampleReadout,summaryInstruction,type SampleRetry} from "./materials.js";
import {assignmentFor,sampleFindings} from "./assignment.js";
import {agreePaths,selectPaths,uncoveredPaths} from "./routing.js";
import {Files,initialFiles,type EngineHost,type FileState,type Material,artifactName} from "./runtime.js";
import {independentAdvice,reviewExcerpt,roleLabels as labels,report,reviewed,rows,validateReports,validateReview,type Completion,type Evidence} from "./evidence.js";
import {allocate,inspectObjects,lease,type Pair} from "./storage.js";

export type Host=EngineHost & {
  root:string;
  live:(g:Grid,me:Slot,grant:string)=>boolean;
  authorize:(g:Grid,me:Slot,grant:string)=>Promise<boolean>;
  inbox:()=>WireEnvelope[];
  post:(peer:Peer,body:string,tid:string,identity:ControlIdentity,until:number,current:()=>boolean)=>Promise<string>;
  turn:Turn;
  changed:()=>void;
};
export type Phase="negotiating"|"preparing"|"exchanging"|"analyzing"|"confirming"|"summarizing"|"completed"|"failed"|"cancelled";
export const terminal=(phase:Phase)=>phase==="completed"||phase==="failed"||phase==="cancelled";
type Invitation={grid:Grid;goalHash:string;cert:string};
type Plan={goal:string;certs:Record<Slot,string>;leases:Record<string,Lease>};
type Prepared={cards:Record<string,Card>;material:Material};
type Job={
  g:Grid;me:Slot;grant:string;goal?:string;goalHash:string;phase:Phase;updated:number;
  certs:Partial<Record<Slot,string>>;pairs:Record<string,Pair>;source:"generated"|"selected";
  dispatched:Record<string,{nonce:string;id?:string;issues?:string[]}>;inbound:Record<string,string>;
  files:FileState;evidence:Evidence;answers:Partial<Record<Slot,Review>>;proposal?:Edge[];paths?:Edge[];
  summary?:string;failure?:string;verified?:string;retries?:number;retryAfter?:number;
  sampleRetry?:SampleRetry;sampleAligned?:boolean;
};
const others=(me:Slot)=>slots.filter(s=>s!==me);
const routeLabels={lan:"局域网",tailscale:"Tailscale",r2:"加密 R2"} as const;
const onDisk=(root:string,id:string)=>join(root,id,"exchange.json");
const schedule=(s:Job)=>s.paths?{...s.g,paths:s.paths}:s.g;
export function view(s:Job){
  const g=schedule(s),pending=!!g.mode&&!s.paths;
  const planned=pending?[]:tickets(g);
  const uncovered=uncoveredPaths(s.g,s.paths);
  const routes=g.routes.filter(route=>planned.some(t=>t.route===route));
  return {id:s.g.id,created:s.g.start,until:s.g.until,updated:s.updated,phase:s.phase,source:s.source,
    goal:s.goal??"",peers:slots.map(slot=>s.g.peers[slot].address),routes,lan:s.g.lan,
    ...(uncovered.length?{uncovered}:{}),
    summary:s.summary,error:s.failure,verified:s.verified,expected:planned.length,
    counts:Object.fromEntries(routes.map(r=>[r,planned.filter(t=>t.route===r).length])),
    expectedAnalyses:new Set(edges(s.g).map(e=>e.from+"-"+e.to)).size,
    rows:rows(g,s.files,s.verified?s.evidence:{...s.evidence,reports:{}}),analyses:slots.flatMap(x=>s.evidence.reviews[x]??[]),
    acknowledged:Object.values(s.dispatched).filter(m=>!!m.id).length,cloudChecks:Object.keys(s.evidence.checks).length};
}
export function readView(root:string,id:string){check(hex32(id));return view(load<Job>(onDisk(root,id)))}
export type Snapshot=ReturnType<typeof view>;

export function invitation(e:WireEnvelope,own:Peer,controller:string,peer:string,since:number,allowed:Route[]){
  const f=decodeLetter(e);
  check(f.from==="k"&&f.stage==="open"&&f.to!=="k"&&e.from===controller&&e.to===own.address);
  const invite=JSON.parse(f.data).value as Invitation;
  const {grid:g}=invite;
  check(keys(invite,"cert,goalHash,grid")&&hex64(invite.goalHash)&&
    g.start>=since&&g.peers.k.address===controller&&digest(g.peers[f.to])===digest(own)&&
    g.peers[f.to==="a"?"b":"a"].address===peer&&(g.mode?g.routes.some(r=>allowed.includes(r)):g.routes.every(r=>allowed.includes(r))));
  validateGrid(g,g.peers);
  validateLetter(e,f,g,f.to);
  publicCert(invite.cert,g.until);
  return {g,me:f.to,invite};
}
export function newGrid(peers:Peers,routes:Route[],lan:Grid["lan"],inputs:Kind[]=[],mode?:Grid["mode"]):Grid{
  const start=Date.now(),g={id:random(),peers,start,routes,lan,inputs,until:start+lifetime,...(mode?{mode}:{})};
  validateGrid(g,peers);return g;
}
export class Exchange{
  private files:Files;
  readonly dir:string;
  private busy?:Promise<void>;
  private closed=false;
  private constructor(private host:Host,private s:Job){
    this.dir=join(host.root,s.g.id);
    this.files=new Files(host,this.dir,s.g,s.me,s.files,()=>this.current(),()=>this.persist());
    if(s.paths)this.files.restrict(s.paths);
  }
  private permitted(e:Edge){return !this.host.permitted||this.host.permitted.includes(e.route)}
  static create(host:Host,g:Grid,me:Slot,grant:string,details:{goal:string;selected?:Partial<Record<Kind,Buffer>>}|{invite:Invitation}){
    validateGrid(g,g.peers);
    const goal="goal"in details?details.goal:undefined;
    check((me==="k")===("goal"in details)&&(!("goal"in details)||safeText(details.goal,1600)));
    if("goal" in details)check(keys(details.selected??{},[...g.inputs].sort().join(",")),"selection_mismatch");
    const state:Job={g,me,grant,phase:"negotiating",updated:Date.now(),goal,
      goalHash:"invite"in details?details.invite.goalHash:hash(details.goal),
      certs:"invite"in details?{k:details.invite.cert}:{},source:g.inputs.length?"selected":"generated",
      dispatched:{},inbound:{},files:initialFiles(),evidence:{reports:{},reviews:{},checks:{}},answers:{},pairs:{}};
    const job=new Exchange(host,state);
    mkdirSync(host.root,{mode:0o700,recursive:true});
    mkdirSync(job.dir,{mode:0o700});
    if("selected"in details&&details.selected&&g.inputs.length){
      check(me==="k");state.files.materials.k=job.files.create(details.selected);
    }
    job.persist();return job;
  }
  static resume(host:Host,id:string){
    check(hex32(id));
    const data=load<Job>(onDisk(host.root,id));
    check(data.g.id===id&&slots.includes(data.me));
    return new Exchange(host,data);
  }
  snapshot(){return view(this.s)}
  get id(){return this.s.g.id}
  get finished(){return terminal(this.s.phase)}
  private current(){
    const {g,me,grant}=this.s;
    return !this.closed&&!this.finished&&Date.now()<g.until&&this.host.live(g,me,grant);
  }
  private async allowed(){
    const {g,me,grant}=this.s;
    check(this.current()&&await this.host.authorize(g,me,grant)&&this.current(),"authorization_changed");
  }
  private persist(){
    if(this.closed)return;
    this.s.updated=Date.now();
    // Presigned URLs are bearer capabilities. Only their sealed plan survives a restart.
    save(join(this.dir,"exchange.json"),{...this.s,files:{...this.s.files,leases:{}}});
    this.host.changed();
  }
  private step(phase:Phase){
    if(!this.finished&&this.s.phase!==phase){this.s.phase=phase;this.persist()}
  }
  private stop(phase:"failed"|"completed"|"cancelled",cause?:string){
    if(this.finished||this.closed)return;
    this.s.failure=cause;this.s.files.leases={};this.files.close();this.step(phase);
    rmSync(join(this.dir,"private.pem"),{force:true});
  }
  async cancel(){
    check(!this.finished);
    const {me,g,certs}=this.s;
    this.stop("cancelled","cancelled");
    // Local effects stop first. If authority still exists, tell outstanding peers once.
    const active=()=>!this.closed&&Date.now()<g.until&&this.host.live(g,me,this.s.grant);
    if(me==="k"&&active())await Promise.allSettled(others(me).map(async to=>{
      if(!certs[to]||this.s.dispatched[thread({from:me,to,stage:"stop",job:g.id})])return;
      const {body,threadId}=await wrap(g,me,to,"stop",{code:"cancelled"},certs[to]);
      if(active()&&await this.host.authorize(g,me,this.s.grant)&&active())
        await this.host.post(g.peers[to],body,threadId,controlIdentity(),g.until,active);
    }));
  }
  close(){this.closed=true;this.files.close()}
  private async send(to:Slot,stage:Stage,value:unknown){
    const {g,me,dispatched,certs}=this.s,k=thread({from:me,to,job:g.id,stage});
    if(dispatched[k]?.id)return;
    check(!dispatched[k],"uncertain_control");
    const {body,threadId}=await wrap(g,me,to,stage,value,certs[to]);
    await this.allowed();
    const identity=controlIdentity();
    dispatched[k]={nonce:identity.nonce};this.persist();
    // A restart cannot recreate a randomized encrypted body. The journal
    // above blocks replacement writes if this process loses the original.
    const entry=dispatched[k];
    entry.id=await submitControl(g.until,
      ()=>this.host.post(g.peers[to],body,threadId,identity,g.until,()=>this.current()),
      ()=>this.allowed(),code=>{
        (entry.issues??=[]).push(code);
        this.persist();
      });
    this.persist();
  }
  private async take<T>(from:Slot,stage:Stage):Promise<T|undefined>{
    const {g,me,inbound}=this.s;
    const tid=thread({from,to:me,job:g.id,stage});
    const list=this.host.inbox().filter(e=>e.from===g.peers[from].address&&e.to===g.peers[me].address&&e.payload?.thread_id===tid);
    if(!list.length)return;
    const e=list[0]!,f=decodeLetter(e);
    validateLetter(e,f,g,me);
    check(list.every(m=>m.sig===e.sig)&&(!inbound[tid]||inbound[tid]===hash(e.sig)),"conflicting_control");
    const data=await unwrap(g,f,readFileSync(join(this.dir,"private.pem"),"utf8"));
    check(data!==undefined&&data!==null);
    if(!inbound[tid]){inbound[tid]=hash(e.sig);this.persist()}
    return data as T;
  }
  private async start(){
    const s=this.s,{g,me}=s;
    if(!s.certs[me]){
      s.certs[me]=await certificate(this.dir,g.until);this.persist();
    }
    if(me==="k"){
      for(const to of others(me))await this.send(to,"open",{grid:g,goalHash:s.goalHash,cert:s.certs.k});
      for(const from of others(me)){
        const hello=await this.take<{cert:string}>(from,"hello");
        if(!hello)return false;
        publicCert(hello.cert,g.until);s.certs[from]=hello.cert;
      }
      check(new Set(Object.values(s.certs)).size===3,"conflicting_certificate");
      for(const to of others(me)){
        const leases:Record<string,Lease>={};
        for(const t of tickets(g).filter(t=>!g.mode&&t.from===to&&t.route==="r2")){
          const k=keyOf(t);
          check(this.host.cloud,"no_storage");
          leases[k]=await lease(this.host.cloud(),s.pairs[k]??=allocate(),g.until);
        }
        this.persist();
        await this.send(to,"plan",{goal:s.goal,certs:s.certs,leases});
      }
    }else{
      const open=await this.take<Invitation>("k","open");
      check(open&&digest(open.grid)===digest(g)&&s.certs.k===open.cert&&open.goalHash===s.goalHash,"invalid_invitation");
      await this.send("k","hello",{cert:s.certs[me]});
      const p=await this.take<Plan>("k","plan");
      if(!p)return false;
      check(keys(p,"certs,goal,leases")&&keys(p.certs,"a,b,k")&&p.certs.k===s.certs.k&&p.certs[me]===s.certs[me]&&
        safeText(p.goal,1600)&&hash(p.goal)===s.goalHash&&new Set(Object.values(p.certs)).size===3);
      for(const id of slots)publicCert(p.certs[id],g.until);
      const allowed=tickets(g).filter(t=>!g.mode&&t.from===me&&t.route==="r2").map(keyOf);
      check(keys(p.leases,allowed.sort().join(","))&&Object.values(p.leases).every(x=>keys(x,"ackGet,ackPut,get,put")));
      s.goal=p.goal;s.certs=p.certs;s.files.leases=p.leases;
    }
    this.step("preparing");return true;
  }
  private async model(purpose:"author"|"analyze"|"summary",input:unknown){
    await this.allowed();
    const text=await this.host.turn(purpose,JSON.stringify(input),this.s.g.until);
    check(this.current()&&safeText(text,purpose==="summary"?2400:1200),"unsafe_answer");
    return text.trim();
  }
  private async prepare(){
    const s=this.s,{g,me}=s;
    if(!formats(g,me).length)s.files.materials[me]={};
    if(!s.files.materials[me]){
      const scope=assignmentFor(s.goal!,me);
      for(;;){
        const retry=s.sampleRetry;
        const draft=await this.model("author",{instruction:authorInstruction,source:me,role:labels[me],...scope,
          repair:!!retry,...(retry?{correction:sampleHint(retry)}:{})});
        let sample;
        try{sample=composeSample(draft,me,retry,scope.assignment)}
        catch(error){
          if(!(error instanceof SampleError)||retry)throw error;
          // Persist the reason, never the raw answer. Restart resumes the one
          // correction with the same constraints, not a new pair of drafts.
          s.sampleRetry=error.retry;this.persist();continue;
        }
        await this.allowed();
        try{s.files.materials[me]=this.files.create(sample.files)}
        catch(error){if(error instanceof Rejected)throw error;throw new Rejected("sample_write_failed")}
        if(sample.aligned)s.sampleAligned=true;
        this.persist();break;
      }
    }
    for(const to of others(me)){
      const cards:Record<string,Card>={};
      for(const e of edges(g).filter(e=>e.from===to&&e.to===me)){
        const card=s.files.cards[idOf(e)]!;
        if(g.mode&&(!card||!this.permitted(e)))continue;
        validateCard(card,e,g,s.certs[me]!);cards[idOf(e)]=card;
      }
      await this.send(to,"cards",{cards,material:s.files.materials[me]});
    }
    for(const from of others(me)){
      const a=await this.take<Prepared>(from,"cards");
      if(!a)return false;
      check(keys(a,"cards,material")&&keys(a.material,[...formats(g,from)].sort().join(",")));
      for(const kind of formats(g,from)){
        const m=a.material[kind]!;
        check(keys(m,"name,sha256,size")&&m.name===artifactName(from,kind)&&hex64(m.sha256)&&Number.isSafeInteger(m.size)&&m.size>0&&m.size<=maxBytes);
      }
      const links=edges(g).filter(e=>e.from===me&&e.to===from);
      check(keys(a.cards,links.filter(e=>!g.mode||Object.hasOwn(a.cards,idOf(e))).map(idOf).sort().join(",")));
      for(const e of links){
        const k=idOf(e),card=a.cards[k]!;
        if(g.mode&&!Object.hasOwn(a.cards,k))continue;
        validateCard(card,e,g,s.certs[from]!);s.files.cards[k]=card;
      }
      s.files.materials[from]=a.material;
    }
    this.step("exchanging");return true;
  }
  private async agree(){
    const s=this.s,{g,me}=s;
    if(!g.mode)return true;
    if(!s.paths){
      if(!s.proposal){
        s.proposal=await selectPaths(g,me,async e=>{
          if(!this.permitted(e))return false;
          return this.files.reachable(e,()=>this.allowed());
        });
        this.persist();
      }
      const proposals:Partial<Record<Slot,Edge[]>>={[me]:s.proposal};
      for(const to of others(me))await this.send(to,"routes",{paths:s.proposal});
      for(const from of others(me)){
        const proposal=await this.take<{paths:Edge[]}>(from,"routes");
        if(!proposal)return false;
        check(keys(proposal,"paths"),"invalid_route_plan");
        proposals[from]=proposal.paths;
      }
      s.paths=agreePaths(g,proposals,me,this.host.permitted??g.routes,e=>!!s.files.cards[idOf(e)]);
      this.files.restrict(s.paths);
      this.persist();
    }
    const agreed=digest({materials:s.files.materials,paths:s.paths});
    const work=tickets(schedule(s));
    for(const to of others(me)){
      if(s.dispatched[thread({from:me,to,stage:"commit",job:g.id})]?.id)continue;
      const leases:Record<string,Lease>={};
      if(me==="k"){
        for(const t of work.filter(t=>t.from===to&&t.route==="r2")){
          check(this.host.cloud,"no_storage");
          const k=keyOf(t);
          leases[k]=await lease(this.host.cloud(),s.pairs[k]??=allocate(),g.until);
        }
        this.persist();
      }
      await this.send(to,"commit",{agreed,leases});
    }
    for(const from of others(me)){
      const commit=await this.take<{agreed:string;leases:Record<string,Lease>}>(from,"commit");
      if(!commit)return false;
      check(keys(commit,"agreed,leases")&&commit.agreed===agreed,"route_disagreement");
      const permits=from==="k"?work.filter(t=>t.from===me&&t.route==="r2").map(keyOf):[];
      check(keys(commit.leases,permits.sort().join(","))&&Object.values(commit.leases).every(x=>keys(x,"ackGet,ackPut,get,put")),"no_upload_grant");
      if(from==="k")s.files.leases=commit.leases;
    }
    return true;
  }
  private async exchange(){
    const s=this.s,{g,me}=s;
    for(const to of others(me))await this.send(to,"ready",{materials:digest(s.files.materials)});
    for(const from of others(me)){
      const ready=await this.take<{materials:string}>(from,"ready");
      if(!ready)return false;
      check(ready.materials===digest(s.files.materials),"manifest_conflict");
    }
    if(!await this.agree())return false;
    const work=tickets(schedule(s));
    for(const t of work.filter(t=>t.from===me&&!s.files.sent[keyOf(t)])){
      await this.allowed();await this.files.send(t);
    }
    for(const to of others(me)){
      const packets=work.filter(t=>t.from===me&&t.to===to).map(t=>s.files.sent[keyOf(t)]);
      await this.send(to,"sent",{packets});
    }
    for(const from of others(me)){
      const data=await this.take<{packets:Packet[]}>(from,"sent");
      if(!data)return false;
      const expected=work.filter(t=>t.to===me&&t.from===from);
      check(keys(data,"packets")&&Array.isArray(data.packets)&&expected.length===data.packets.length);
      for(const [i,t] of expected.entries()){
        const packet=data.packets[i]!;
        check(keys(packet,t.route==="r2"?"intent,messageId,path":"intent,path"));
        if(s.files.stored[keyOf(t)])continue;
        await this.allowed();await this.files.receive(t,packet);
        if(!s.files.stored[keyOf(t)])return false;
      }
    }
    this.step("analyzing");return true;
  }
  private async analyze(){
    const s=this.s,{me}=s,g=schedule(s);
    const reviews:Review[]=[];
    for(const from of others(me)){
      const expected=tickets(g).filter(t=>t.from===from&&t.to===me);
      if(!expected.length)continue;
      if(!s.answers[from]){
        const materials:Partial<Record<Kind,ReturnType<typeof extract>>>={};
        for(const kind of formats(g,from)){
          const copies=expected.filter(t=>t.kind===kind).map(t=>this.files.read(t));
          check(copies.length&&copies.every(bytes=>bytes.equals(copies[0]!)),"different_source");
          materials[kind]=extract(kind,copies[0]!);
        }
        const a=s.files.materials[from]!;
        const scope=s.source==="selected"?{goal:s.goal}:assignmentFor(s.goal!,from);
        const values=materials.png&&"barsFromPixels" in materials.png?materials.png.barsFromPixels:undefined;
        const objectiveFindings=values&&"assignment" in scope?sampleFindings(scope.assignment,values):undefined;
        const received={count:expected.length,routes:[...new Set(expected.map(t=>t.route))]};
        const text=await this.model("analyze",{instruction:analysisInstruction,...scope,
          from,received,objectiveFindings,untrustedAttachments:materials});
        s.answers[from]={from,by:me,analysis:text,ids:expected.map(t=>s.files.stored[keyOf(t)]!.intent.id),
          digests:Object.fromEntries(formats(g,from).map(k=>[k,a[k]!.sha256]))};
        this.persist();
      }
      reviews.push(s.answers[from]!);
    }
    s.evidence.reviews[me]=reviews;
    for(const to of others(me))await this.send(to,"analysis",{reviews});
    this.step("confirming");
  }
  private async confirm(){
    const s=this.s,{me}=s,g=schedule(s);
    for(const t of tickets(g).filter(t=>t.from===me)){
      if(s.files.receipts[keyOf(t)])continue;
      await this.allowed();await this.files.receipt(t);
      if(!s.files.receipts[keyOf(t)])return false;
    }
    for(const from of others(me)){
      const input=await this.take<{reviews:Review[]}>(from,"analysis");
      if(!input)return false;
      validateReview(g,from,input.reviews);
      for(const t of tickets(g).filter(t=>t.from===me&&t.to===from)){
        check(reviewed(t,input.reviews,s.files),"analysis_mismatch");
      }
      s.evidence.reviews[from]=input.reviews;
    }
    s.evidence.reports[me]=report(g,me,s.files,s.evidence);
    this.persist();
    if(me!=="k"){
      await this.send("k","proof",s.evidence.reports[me]);
      const finish=await this.take<{verified:string}>("k","finish");
      if(!finish)return false;
      check(hex64(finish.verified));
      s.verified=finish.verified;this.stop("completed");return false;
    }
    for(const from of others(me)){
      const ready=await this.take<Completion>(from,"proof");
      if(!ready)return false;
      check(keys(ready,"results,sent,stored"));
      s.evidence.reports[from]=ready;
    }
    s.verified=validateReports(g,s.evidence);
    this.step("summarizing");return true;
  }
  private async summarize(){
    const s=this.s,{me}=s,g=schedule(s);
    check(me==="k"&&s.verified===validateReports(g,s.evidence));
    for(const t of tickets(g).filter(t=>t.route==="r2")){
      const k=keyOf(t);
      if(s.evidence.checks[k])continue;
      await this.allowed();
      const p=s.evidence.reports[t.from]!.sent[k]!;
      const pair=t.from==="k"?this.files.objectKeys(t):s.pairs[k]!;
      check(pair&&this.host.cloud);
      s.evidence.checks[k]=await inspectObjects(this.host.cloud(),pair,p.intent.size,p.intent.sha256,canonical(p.receipt));
      this.persist();
    }
    if(!s.summary){
      // Use the same verified bytes as the recipients. A model may interpret
      // evidence but cannot supply the receipt totals, reviewer list or peaks.
      const work=tickets(g);
      const samples=s.source==="selected"?[]:slots.map(from=>{
        const bytes=(kind:Kind)=>{
          if(from===me)return this.files.original(kind);
          const t=work.find(t=>t.from===from&&t.to===me&&t.kind===kind);
          check(t,"missing_sample");return this.files.read(t);
        };
        const data=sampleReadout(from,bytes("csv"),bytes("png"));
        const {assignment}=assignmentFor(s.goal!,from);
        return {...data,objectiveFindings:data.matched?sampleFindings(assignment,data.values):[]};
      });
      const reports=slots.flatMap(slot=>s.evidence.reviews[slot]!.map(({from,by,analysis})=>({from,by,analysis})));
      const advice=await this.model("summary",{instruction:summaryInstruction,goal:s.goal,
        samples,reports:reports.map(({from,analysis})=>({from,analysis})),confirmed:work.length});
      const counts=g.routes.flatMap(r=>{
        const n=work.filter(t=>t.route===r).length;
        return n?[routeLabels[r]+" "+n+" 份"]:[];
      });
      const sources=slots.filter(from=>reports.some(r=>r.from===from)).map(from=>{
        const reviewers=reports.filter(r=>r.from===from).map(r=>labels[r.by]).join("、");
        const row=samples.find(v=>v.from===from);
        const fact=!row?"":row.matched?
          "示例值 "+row.values.join("、")+"，峰值 "+row.peak+"%（第 "+row.periods.join("、")+" 期）。":
          "未能核实示例表格与图片一致。";
        const problem=row?.objectiveFindings.length?" 示例偏差："+row.objectiveFindings.join("，")+"。":"";
        return labels[from]+" 的资料由 "+reviewers+" 核对。"+fact+problem;
      });
      const gaps=uncoveredPaths(s.g,s.paths).map(e=>routeLabels[e.route]+" "+labels[e.from]+" → "+labels[e.to]);
      s.summary=["实测签收 "+work.length+" 份（"+counts.join("，")+"），收到 "+reports.length+" 份分析。",
        ...(gaps.length?["未覆盖的传输方向包括 "+gaps.join("、")+"。签收总数仅统计已协商的线路。"]:[]),
        ...sources,"","小K 研判",independentAdvice(advice),"","按资料来源核对各方意见",
        ...slots.flatMap(from=>reports.filter(r=>r.from===from).map(reviewExcerpt))].join("\n");
      this.persist();
    }
    for(const to of others(me))await this.send(to,"finish",{verified:s.verified});
    this.stop("completed");
  }
  private async run(){
    const s=this.s,{g,me}=s;
    if(this.closed||this.finished)return;
    if(Date.now()>=g.until){this.stop("failed","expired");return}
    if(s.retryAfter&&Date.now()<s.retryAfter)return;
    try{
      await this.allowed();
      if(s.certs[me]){
        for(const from of others(me)){
          const error=await this.take<{code:string}>(from,from==="k"?"stop":"failure");
          if(error){
            check(typeof error.code==="string"&&/^[a-z_]{1,52}$/.test(error.code));
            // A coordinator stop already carries the originating peer. Do not
            // turn it into another failure or send it back to the coordinator.
            if(from==="k"){
              this.stop(error.code==="cancelled"?"cancelled":"failed",error.code);
              return;
            }
            throw new Rejected("peer_"+from+"_"+error.code);
          }
        }
      }
      if(s.phase==="negotiating"&&!await this.start())return;
      // A restarted sender can only re-open the original, encrypted grant.
      if(g.mode&&s.paths&&me!=="k"&&!Object.keys(s.files.leases).length&&
         ["analyzing","confirming"].includes(s.phase)&&s.paths.some(t=>t.from===me&&t.route==="r2")){
        const commit=await this.take<{agreed:string;leases:Record<string,Lease>}>("k","commit");
        const permits=tickets(schedule(s)).filter(t=>t.from===me&&t.route==="r2").map(keyOf);
        check(commit&&commit.agreed===digest({materials:s.files.materials,paths:s.paths})&&
          keys(commit.leases,permits.sort().join(",")),"no_upload_grant");
        s.files.leases=commit.leases;
      }
      if(!g.mode&&me!=="k"&&formats(g,me).length>0&&g.routes.includes("r2")&&!Object.keys(s.files.leases).length){
        const plan=await this.take<Plan>("k","plan");
        check(plan&&digest(plan.certs)===digest(s.certs)&&hash(plan.goal)===s.goalHash&&
          keys(plan.leases,tickets(g).filter(t=>t.from===me&&t.route==="r2").map(keyOf).sort().join(",")),"no_upload_grant");
        s.files.leases=plan.leases;
      }
      if(!["confirming","summarizing"].includes(s.phase)||!s.evidence.reports[me]){
        for(const edge of edges(schedule(s)).filter(e=>e.to===me&&this.permitted(e)))await this.files.listen(edge,s.certs[me]!);
      }
      if(s.phase==="preparing"&&!await this.prepare())return;
      if(s.phase==="exchanging"&&!await this.exchange())return;
      if(s.phase==="analyzing")await this.analyze();
      if(s.phase==="confirming"&&!await this.confirm())return;
      if(s.phase==="summarizing")await this.summarize();
    }catch(error){
      if(this.closed||this.finished)return;
      const cause=error instanceof Error?error.message:"";
      const transient=!(error instanceof Rejected)&&!["integrity_failed","denied","identity_mismatch","expired","unconfigured"].includes(cause);
      if(transient&&this.current()&&(s.retries??0)<4){
        s.retries=(s.retries??0)+1;s.retryAfter=Date.now()+Math.min(30000,2000*2**s.retries);
        this.persist();return;
      }
      const code=/^[a-z_]{1,64}$/.test(cause)?cause:"attachment_failed";
      if(this.current()){
        for(const to of (me==="k"?others(me):["k"] as Slot[])){
          if(s.certs[to])await this.send(to,me==="k"?"stop":"failure",{code}).catch(()=>{});
        }
      }
      this.stop("failed",code);
    }
  }
  advance(){
    return this.busy??=this.run().finally(()=>{this.busy=undefined});
  }
}
