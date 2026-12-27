import {KTeamError, record} from '../errors.js';

export const definitionKinds = [
  'Concept','Term','Class','Property','Relationship','Metric','Rule','SourceMapping','Page','TypedPage',
] as const;
export type DefinitionKind = typeof definitionKinds[number];

const knowledge = {
  snippet:['candidate'], candidate:['draft'], draft:['review','rejected'],
  review:['published','certified','rejected'], published:['deprecated','superseded'], certified:['deprecated','superseded'],
};

// Validate projections from the authority. In particular Task is never mutated here.
const transitions:Record<string,Record<string,string[]>> = {
  Intent:{
    proposed:['accepted','amended','cancelled','expired'],
    accepted:['in_progress','blocked','expired','amended','cancelled'],
    in_progress:['completed','blocked','expired','amended','cancelled'],
    blocked:['in_progress','amended','cancelled','expired'], amended:['accepted','cancelled','expired'],
  },
  Task:{todo:['doing','blocked','dropped'],doing:['review','blocked','dropped'],
    review:['done','doing','blocked','dropped'],blocked:['doing','review','dropped']},
  Decision:{draft:['proposed'],proposed:['decided'],decided:['superseded']},
  Commitment:{promised:['in_progress','broken','renegotiated'], in_progress:['fulfilled','broken','renegotiated']},
  Approval:{pending:['approved','rejected','expired']},
};

function invalid():never { throw new KTeamError('ontology_invalid_transition',409); }
const present=(v:unknown):v is string=>typeof v==='string' && !!v.trim();
export function verifyTransition(kind:string,from:string,to:string,detail:Record<string,unknown>={}) {
  const business=definitionKinds.some(k=>k===kind);
  const table:Record<string,string[]>|undefined=business ? knowledge : Object.hasOwn(transitions,kind)?transitions[kind]:undefined;
  if (!table || !Object.hasOwn(table,from) || !table[from]!.includes(to)) invalid();
  if (kind==='Intent' && (to==='expired'||to==='amended')) {
    if (!present(detail.eventId) || (detail.via!=='task.amend' && !(to==='expired' && detail.via==='sequencer'))) invalid();
  }
  if (kind==='Task' && to==='done') {
    const delivered=Array.isArray(detail.artifacts) && detail.artifacts.length>0;
    if (detail.artifacts!==undefined && !Array.isArray(detail.artifacts)) invalid();
    if (Array.isArray(detail.artifacts) && detail.artifacts.some(a=>!present(a))) invalid();
    if (delivered===present(detail.noDeliveryReason) || !Array.isArray(detail.caveats) || detail.caveats.some(c=>!present(c))) invalid();
  }
  if (kind==='Decision' && to==='superseded' &&
    (!present(detail.id) || !present(detail.replacementId) || detail.id===detail.replacementId || detail.replacementStatus!=='decided')) invalid();
  if (kind==='Commitment' && to==='broken' && (!present(detail.eventId) || !present(detail.recipient))) invalid();
  if (kind==='Approval' && to==='approved' && detail.conditions!==undefined &&
    (!Array.isArray(detail.conditions) || detail.conditions.some(c=>!present(c)))) invalid();
  if (business && (to==='published'||to==='certified')) {
    if ((kind==='Metric')!==(to==='certified')) invalid();
    if (kind==='Metric') {
      const spec=record(detail.metric);
      if (detail.status!=='certified' || !Number.isSafeInteger(detail.validFrom) || !Number.isSafeInteger(detail.validUntil)
        || Number(detail.validFrom)<=0 || Number(detail.validUntil)<=Number(detail.validFrom)
        || ['formula','grain','timeBasis','filters','unit','owner'].some(k=>!present(spec[k]))) {
        throw new KTeamError('ontology_metric_incomplete');
      }
    }
  }
}

export function approvalAllows(status:string,conditions:string[],verified:ReadonlySet<string>) {
  return status==='approved' && conditions.every(c=>present(c) && verified.has(c));
}

const references:Record<string,readonly [readonly string[],readonly string[]]> = {
  member_of:[['Actor'],['Team']],in_space:[['Task','Team','Message','Meeting'],['Space']],
  steward_of:[['Actor'],['Domain']],decomposed_into:[['Intent'],['Task']],assigned_to:[['Task'],['Actor']],
  depends_on:[['Task'],['Task']],decided_by:[['Decision'],['Actor']],affects:[['Decision'],[...definitionKinds,'Task']],
  certifies:[['Approval'],definitionKinds],based_on:[['Approval'],['Decision']],
  evidences:[['Artifact'],[...definitionKinds,'Snippet','Decision']],made_by:[['Commitment'],['Actor']],
  delivers:[['Commitment'],['Artifact']],about:[['Task','Commitment'],definitionKinds],
  mentions:[['Message','Meeting'],[...definitionKinds,'Snippet']],transfers:[['Handoff'],['Task']],
  impacts:[['Deviation'],['Task','Decision']],denotes:[['Term'],['Concept']],
  declares:[['TypedPage'],['Class','Property','Relationship']],
  instance_of:[['Concept'],['Class']],describes:[['Property','Relationship','Page','TypedPage','SourceMapping'],['Concept','Metric','Rule','Class']],
  derived_from:[['Snippet','Page','Metric','TypedPage','Artifact'],['Snippet','Artifact']],
  supersedes:[['Decision'],['Decision']],uses:[['Event'],definitionKinds],in_task:[['Event'],['Task']],
  by:[['Event','Approval'],['Actor']],
};
export function verifyLink(from:string,relation:string,to:string) {
  const scopes=Object.hasOwn(references,relation)?references[relation]:undefined;
  if (!scopes || !scopes[0].includes(from) || !scopes[1].includes(to)) throw new KTeamError('ontology_invalid_relation');
}
