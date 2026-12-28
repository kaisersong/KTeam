import type {DatabaseSync} from 'node:sqlite';
import {fields, KTeamError, text} from '../errors.js';
import {LOCAL_HUMAN} from '../service/collaboration.js';
import {digest} from './evidence.js';
import {verifyLink,verifyTransition} from './lifecycle.js';
import type {CollaborationFacts, CollaborationFact, WorkReference} from './collab-projection.js';
import type {PackItem} from './types.js';
import {knowledgeGraph} from './graph.js';

type Input=Record<string,unknown>;
type Link={ref:string;workVersion:string;version:number;id:string;at:number;source:number};
type Proposal={id:string;kind:'Decision'|'Deviation';concept:string;version:number;status:string;
  taskId?:string;taskVersion?:string;replacementId?:string;revision:number;principal:string;at:number};
export type LinkedWork={item:CollaborationFact;link:Link};

function denied():never { throw new KTeamError('ontology_access_denied',403); }
function conflict():never { throw new KTeamError('ontology_revision_conflict',409); }

export function needsWork(tool:unknown,input:unknown) {
  return typeof tool==='string' && (tool.startsWith('collab_') ||
    ((tool==='ontology_get_metric' || tool==='ontology_submit_feedback') && !!input && typeof input==='object' && Object.hasOwn(input,'taskId')));
}

export class Collaboration {
  constructor(private db:DatabaseSync, private domain:string, private principal:string,
    private now:number, private current:PackItem[]) {}

  private log(action:string,subject:string,value:unknown) {
    this.db.prepare('INSERT INTO events(domain,principal,action,subject,at,detail) VALUES(?,?,?,?,?,?)')
      .run(this.domain,this.principal,action,subject,this.now,JSON.stringify(value));
  }
  private notice(link:Link,reason:'deviation_submitted'|'deviation_recorded'|'delivery_caveats'|'commitment_disputed'|'commitment_broken',event:string) {
    const key=digest([link.id,link.version,link.ref,link.workVersion,reason,event]);
    if (this.db.prepare("SELECT 1 FROM events WHERE domain=? AND action='collab_notice' AND subject=?").get(this.domain,key)) return;
    const scope={taskId:link.ref,taskVersion:link.workVersion,concept:link.id,version:link.version,event};
    this.log(reason,key,scope);
    this.log('collab_notice',key,{...scope,recipient:LOCAL_HUMAN,reason});
  }
  private links() {
    const versions=new Map(this.current.map(i=>[i.id,i.version]));
    const links=new Map<string,Link>();
    for (const row of this.db.prepare("SELECT seq,at,subject,detail FROM events WHERE domain=? AND action='about' ORDER BY seq")
      .all(this.domain)) {
      const id=String(row.subject);
      const link:Link={...JSON.parse(String(row.detail)),id,at:Number(row.at),source:Number(row.seq)};
      if (versions.get(id)===link.version) links.set(JSON.stringify([id,link.ref]),link);
    }
    return [...links.values()];
  }
  filter() {
    const pins=new Set(this.links().map(link=>JSON.stringify([link.ref,link.workVersion])));
    return (r:WorkReference)=>pins.has(JSON.stringify([digest([this.domain,r.roomId,r.id]),r.version]));
  }
  private linked(facts:CollaborationFacts,id?:string):LinkedWork[] {
    const visible=new Map(facts.items.map(item=>[digest([this.domain,item.roomId,item.id]),item]));
    const rows:LinkedWork[]=[];
    for (const link of this.links()) {
      if (id!==undefined && id!==link.id) continue;
      const item=visible.get(link.ref);
      if (!item || item.version!==link.workVersion) continue;
      const task=item.assignment;
      // A task-state string cannot adjudicate liability. Reserve this branch for
      // sources with an authoritative commitment finding. Current AIMP receipts
      // can disclose a caveat or a dispute only.
      if (task?.commitment==='broken') {
        verifyTransition('Commitment','in_progress','broken',{eventId:task.eventId,recipient:LOCAL_HUMAN});
        this.notice(link,'commitment_broken',task.eventId);
      }
      if (task?.disputed) this.notice(link,'commitment_disputed',task.eventId);
      if (task?.caveats?.length) this.notice(link,'delivery_caveats',digest([task.ref,task.artifacts,task.declaration,task.caveats]));
      rows.push({link,item});
    }
    return rows;
  }
  private formal(id:string,version:unknown) {
    const item=this.current.find(i=>i.id===id);
    if (!item) denied();
    if (item.version!==version) conflict();
    return item;
  }
  task(facts:CollaborationFacts,id:string,taskId:unknown) {
    const key=text(taskId,'taskId',200);
    const match=this.linked(facts,id).find(row=>row.link.ref===key);
    if (!match) denied();
    return match;
  }
  private proposals() {
    const latest=new Map<string,Proposal>();
    for (const row of this.db.prepare("SELECT detail FROM events WHERE domain=? AND action='collab_proposal' ORDER BY seq").all(this.domain)) {
      const item=JSON.parse(String(row.detail)) as Proposal;
      latest.set(item.id,item);
    }
    return latest;
  }

  tool(tool:string,input:Input,propose:boolean,facts:CollaborationFacts) {
    const id=text(input.id,'id',200);
    if (tool==='collab_get_task' || tool==='collab_list_commitments') {
      const task=tool==='collab_get_task';
      fields(input,task?['id','taskId']:['id']);
      if (!this.current.some(i=>i.id===id)) denied();
      const rows=task?[this.task(facts,id,input.taskId)]:this.linked(facts,id).filter(r=>r.item.assignment?.commitment || r.item.assignment?.disputed);
      const items=rows.slice(0,100).map(({link,item})=>({
        id,taskId:link.ref,version:link.workVersion,status:item.status,next:item.next,
        owner:item.assignment?.assignee??item.owner,deadline:item.assignment?.deadline??item.deadline,
        task:item.assignment?.task,commitment:item.assignment?.commitment,blocked:item.assignment?.blocked,
        disputed:item.assignment?.disputed,noDeliveryDeclared:item.assignment?.declaration?true:undefined,
        artifactCount:item.assignment?.artifacts.length,caveatCount:item.assignment?.caveats?.length,
      }));
      this.log(tool,id,{refs:items.map(i=>i.taskId)});
      return {items,incomplete:facts.incomplete || rows.length>items.length};
    }
    if (!propose || (tool!=='collab_propose_decision' && tool!=='collab_report_deviation')) denied();
    const decision=tool==='collab_propose_decision';
    fields(input,decision?['id','expectedVersion','proposal']:['id','expectedVersion','taskId','taskVersion','impact','remedy']);
    const formal=this.formal(id,input.expectedVersion);
    const task=decision?undefined:this.task(facts,id,input.taskId);
    if (task && task.link.workVersion!==input.taskVersion) conflict();
    const payload=decision?{proposal:text(input.proposal,'proposal',2000).trim()}:
      {taskId:task!.link.ref,taskVersion:task!.link.workVersion,impact:text(input.impact,'impact',2000).trim(),
        remedy:text(input.remedy,'remedy',2000).trim()};
    const key=digest([this.domain,this.principal,tool,id,formal.version,payload]);
    const prior=this.proposals().get(key);
    if (!prior) {
      this.log('collab_proposal',key,{id:key,kind:decision?'Decision':'Deviation',concept:id,version:formal.version,
        status:'draft',revision:1,principal:this.principal,at:this.now,...payload});
      if (task) this.notice(task.link,'deviation_submitted',key);
    }
    this.log(tool,id,{proposal:key,duplicate:!!prior});
    return {id:key,status:prior?.status??'draft'};
  }

  admin(action:string,input:Input,facts:CollaborationFacts) {
    if (this.principal!==LOCAL_HUMAN) denied();
    if (action==='link-definition') {
      fields(input,['id','expectedVersion','target','targetVersion','relation']);
      const from=this.formal(text(input.id,'id',200),input.expectedVersion);
      const to=this.formal(text(input.target,'target',200),input.targetVersion);
      const relation=text(input.relation,'relation',40);
      if (from.id===to.id) conflict();
      verifyLink(from.kind,relation,to.kind);
      const value={id:from.id,version:from.version,target:to.id,targetVersion:to.version,relation};
      const ref=digest([this.domain,value]);
      if (!this.db.prepare("SELECT seq FROM events WHERE domain=? AND subject=? AND action='definition_link'").get(this.domain,ref))
        this.log('definition_link',ref,value);
      return {ref};
    }
    if (action==='graph') {
      fields(input,['id','asOf']);
      const id=text(input.id,'id',200);
      const formal=this.current.find(i=>i.id===id);
      if (!formal) denied();
      const graph=knowledgeGraph(this.db,this.domain,formal,this.current,this.linked(facts,id),[...this.proposals().values()],this.now);
      this.log('graph',id,{version:formal.version});
      return {...graph,incomplete:facts.incomplete};
    }
    const proposals=this.proposals();
    const visible=this.linked(facts);
    const accessible=(p:Proposal)=>!p.taskId || visible.some(row=>row.link.id===p.concept && row.link.ref===p.taskId && row.link.workVersion===p.taskVersion);
    if (action==='collab-inbox') {
      fields(input,[]);
      const notices=this.db.prepare("SELECT detail,at FROM events WHERE domain=? AND action='collab_notice' ORDER BY seq DESC LIMIT 100")
        .all(this.domain).map(row=>({...JSON.parse(String(row.detail)),at:row.at}))
        .filter(n=>n.recipient===LOCAL_HUMAN && visible.some(({link})=>link.ref===n.taskId &&
          link.workVersion===n.taskVersion && link.id===n.concept && link.version===n.version));
      const items=[...proposals.values()].filter(accessible);
      this.log(action,this.domain,{count:items.length});
      return {items,notices,incomplete:facts.incomplete};
    }
    if (action!=='collab-review') denied();
    fields(input,['id','revision','status','reason','replaces']);
    const item=proposals.get(text(input.id,'id',200));
    if (!item || !accessible(item)) denied();
    if (item.revision!==input.revision) conflict();
    this.formal(item.concept,item.version);
    const status=text(input.status,'status',16);
    if (item.kind==='Decision') {
      if (!['proposed','decided'].includes(status)) denied();
      verifyTransition(item.kind,item.status,status);
    } else if (item.status!=='draft' || status!=='recorded') conflict();
    const prior=input.replaces===undefined?undefined:proposals.get(text(input.replaces,'replaces',200));
    if (input.replaces!==undefined && (!prior || prior.kind!=='Decision' || prior.concept!==item.concept || status!=='decided')) conflict();
    const next={...item,status,revision:item.revision+1,reason:text(input.reason,'reason',1000),reviewer:LOCAL_HUMAN,reviewedAt:this.now};
    if (prior) {
      verifyTransition('Decision',prior.status,'superseded',{id:prior.id,replacementId:item.id,replacementStatus:status});
      this.log('collab_proposal',prior.id,{...prior,status:'superseded',replacementId:item.id,revision:prior.revision+1});
    }
    this.log('collab_proposal',item.id,next);
    if (item.kind==='Deviation') this.notice(this.task(facts,item.concept,item.taskId).link,'deviation_recorded',item.id);
    return next;
  }
}
