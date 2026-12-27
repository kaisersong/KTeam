import type {DatabaseSync} from 'node:sqlite';
import {LOCAL_HUMAN} from '../service/collaboration.js';
import {digest} from './evidence.js';
import {verifyLink} from './lifecycle.js';
import type {LinkedWork} from './collab.js';
import type {Definition, PackItem} from './types.js';

type Node={id:string;kind:string;data:Record<string,unknown>};
type Edge={from:string;relation:string;to:string;source:string;at:number};
type Proposal={id:string;kind:string;status:string;concept:string;version:number;taskId?:string;taskVersion?:string;
  replacementId?:string;at:number;reviewedAt?:number};

// The link index is a projection of authorized events and current work. No task,
// message or directory content is copied to a second persistent graph.
export function knowledgeGraph(db:DatabaseSync,domain:string,item:PackItem,current:PackItem[],work:LinkedWork[],proposals:Proposal[],now:number) {
  const nodes=new Map<string,Node>();
  const edges:Edge[]=[];
  const tenant=String(db.prepare('SELECT id FROM domains WHERE name=?').get(domain)!.id);
  const localId=(kind:string,key:string)=>{
    const hash=digest([tenant,kind,key]);
    const uuid=[hash.slice(0,8),hash.slice(8,12),'8'+hash.slice(13,16),'a'+hash.slice(17,20),hash.slice(20,32)].join('-');
    const layer=['Domain','Term','Snippet'].includes(kind)?'business':'collab';
    return ['urn','kteam',tenant,layer,kind,uuid].join(':');
  };
  function node(kind:string,key:string,data:Record<string,unknown>={}) {
    const id=key===item.id && kind===item.kind?item.id:localId(kind,key);
    if (!nodes.has(id)) nodes.set(id,{id,kind,data});
    return nodes.get(id)!;
  }
  function link(source:string,at:number) {
    return (from:Node,relation:string,to:Node)=>{
      verifyLink(from.kind,relation,to.kind);
      edges.push({from:from.id,relation,to:to.id,source,at});
    };
  }
  const definition=node(item.kind,item.id,{...item});
  const active=new Map(current.map(row=>[row.id,row]));
  const declared=db.prepare(`SELECT seq,at,detail FROM events WHERE domain=? AND action='definition_link'
    AND (json_extract(detail,'$.id')=? OR json_extract(detail,'$.target')=?) ORDER BY seq`).all(domain,item.id,item.id);
  for (const row of declared) {
    const record=JSON.parse(String(row.detail));
    const from=active.get(record.id),to=active.get(record.target);
    if (!from || !to || from.version!==record.version || to.version!==record.targetVersion) continue;
    for (const entry of [from,to]) if (!nodes.has(entry.id)) nodes.set(entry.id,{id:entry.id,kind:entry.kind,data:{...entry}});
    link(String(row.seq),Number(row.at))(nodes.get(from.id)!,record.relation,nodes.get(to.id)!);
  }
  const owner=node('Actor',LOCAL_HUMAN,{principal:LOCAL_HUMAN});
  const publish=link(item.source.approval,item.recordedAt);
  publish(owner,'steward_of',node('Domain',tenant,{name:domain}));
  if (item.kind==='Concept' && !edges.some(e=>e.relation==='denotes' && e.to===item.id)) publish(node('Term',item.term,{name:item.term}),'denotes',definition);

  const versions=db.prepare(`SELECT e.seq,e.detail FROM revisions r JOIN events e USING(seq)
    WHERE r.domain=? AND r.concept=? AND r.status IN ('published','certified','deprecated') ORDER BY r.seq`)
    .all(domain,item.id);
  const history:Record<string,unknown>[]=[];
  for (const row of versions) {
    const page=JSON.parse(String(row.detail)) as Definition;
    history.push({version:page.version,status:page.status,recordedAt:page.recordedAt,validFrom:page.validFrom,
      validUntil:page.validUntil,replaces:page.replaces,selected:page.version===item.version});
    if (page.version!==item.version) continue;
    const approval=node('Approval',page.id,{reviewer:page.steward,status:'approved',version:page.version});
    const decision=node('Decision',String(row.seq),{reason:page.reason,status:'decided',version:page.version});
    publish(approval,'certifies',definition);
    publish(approval,'by',owner);
    publish(approval,'based_on',decision);
    publish(decision,'affects',definition);
    publish(decision,'decided_by',owner);
    if (!page.evidence) continue;
    const source=db.prepare(`SELECT source,source_id,version,occurred FROM current_snippets
      WHERE domain=? AND id=? AND content IS NOT NULL`).get(domain,page.evidence);
    if (!source) continue;
    const snippet=node('Snippet',page.evidence,{ref:page.evidence,source:source.source,version:source.version});
    const artifact=node('Artifact',digest([source.source,source.source_id,source.version]),{
      ref:source.source_id,source:source.source,version:source.version,
    });
    const evidence=link(page.evidence,Number(source.occurred));
    evidence(artifact,'evidences',snippet);
    evidence(artifact,'evidences',definition);
    evidence(artifact,'evidences',decision);
  }
  const tasks=new Map<string,Node>();
  for (const {item:fact,link:ref} of work) {
    const assignment=fact.assignment;
    const task=node('Task',ref.ref,{taskId:ref.ref,version:ref.workVersion,state:assignment?.task,
      status:fact.status,next:fact.next,deadline:assignment?.deadline??fact.deadline});
    tasks.set(ref.ref,task);
    link(String(ref.source),ref.at)(task,'about',definition);
    const observed=link(assignment?.eventId??fact.version,now);
    const space=node('Space',fact.roomId);
    observed(task,'in_space',space);
    observed(node('Team',fact.roomId),'in_space',space);
    if (fact.handoff) observed(node('Handoff',fact.handoff.id,{...fact.handoff}),'transfers',task);
    const assigned=assignment?.assignee??fact.owner;
    if (!assigned) continue;
    const actor=node('Actor',assigned,{principal:assigned});
    observed(task,'assigned_to',actor);
    if (!assignment) continue;
    observed(node('Intent',assignment.ref,{state:assignment.intent}),'decomposed_into',task);
    if (assignment.disputed || assignment.caveats?.length) {
      observed(node('Deviation',assignment.eventId,{status:assignment.disputed?'disputed':'disclosed',
        caveatCount:assignment.caveats?.length}),'impacts',task);
    }
    if (!assignment.commitment) continue;
    const promise=node('Commitment',assignment.ref,{status:assignment.commitment,blocked:assignment.blocked,
      deadline:assignment.deadline,caveatCount:assignment.caveats?.length,noDeliveryDeclared:!!assignment.declaration});
    observed(promise,'made_by',actor);
    observed(promise,'about',definition);
    for (const ref of assignment.artifacts) observed(promise,'delivers',node('Artifact',ref,{digest:ref}));
  }

  for (const proposal of proposals) {
    if (proposal.concept!==item.id || proposal.version!==item.version) continue;
    const decide=link(proposal.id,proposal.reviewedAt??proposal.at);
    if (proposal.kind==='Decision' && ['decided','superseded'].includes(proposal.status)) {
      const decision=node('Decision',proposal.id,{...proposal});
      decide(decision,'affects',definition);
      decide(decision,'decided_by',owner);
      if (proposal.replacementId) {
        const replacement=proposals.find(p=>p.id===proposal.replacementId);
        if (replacement) decide(node('Decision',replacement.id,{...replacement}),'supersedes',decision);
      }
    }
    if (proposal.kind==='Deviation' && proposal.status==='recorded' && proposal.taskId) {
      const task=tasks.get(proposal.taskId);
      if (task && task.data.version===proposal.taskVersion) decide(node('Deviation',proposal.id,{...proposal}),'impacts',task);
    }
  }
  const uses=db.prepare(`SELECT seq,action,principal,detail,at FROM events WHERE domain=? AND principal LIKE 'agent:%'
    AND action IN ('feedback','ontology_get_metric','ontology_get_concept','ontology_search','ontology_context_pack')
    AND (subject=? OR EXISTS (SELECT 1 FROM json_each(detail,'$.versions') v WHERE json_extract(v.value,'$[0]')=?))
    ORDER BY seq DESC LIMIT 101`).all(domain,item.id,item.id);
  for (const row of uses.slice(0,100)) {
    const data=JSON.parse(String(row.detail));
    const version=data.versions?.find(([id]:[string])=>id===item.id)?.[1]??data.version;
    const event=node('Event',String(row.seq),{action:row.action,version,comment:data.comment});
    const usage=link(String(row.seq),Number(row.at));
    usage(event,'uses',definition);
    usage(event,'by',node('Actor',String(row.principal),{principal:row.principal}));
    const task=tasks.get(data.taskId);
    if (task && data.taskVersion===task.data.version) usage(event,'in_task',task);
  }
  return {root:definition.id,nodes:[...nodes.values()],links:edges,history,usageTruncated:uses.length>100};
}
