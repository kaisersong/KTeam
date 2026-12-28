import {canonical,check,digest,hex32,hex64,keyOf,keys,formats,safeText,slots,tickets,verifyProof,
  type Grid,type Proof,type Review,type Row,type Slot,type Ticket} from "./contract.js";
import type {FileState} from "./runtime.js";
import type {RemoteCheck} from "./storage.js";

export type Completion={
  sent:Record<string,Proof>;
  stored:Record<string,string>;
  results:Record<string,string>;
};
export type Evidence={reports:Partial<Record<Slot,Completion>>;reviews:Partial<Record<Slot,Review[]>>;checks:Record<string,RemoteCheck>};
export function report(g:Grid,me:Slot,f:FileState,v:Evidence):Completion{
  const stored:Record<string,string>={},results:Record<string,string>={};
  for(const t of tickets(g)){
    const k=keyOf(t);
    if(t.to===me){
      check(f.stored[k],"incomplete_receive");stored[k]=digest(f.stored[k]);
    }
    if(t.from===me){
      check(f.receipts[k],"missing_receipt");
      const review=v.reviews[t.to]?.find(r=>r.from===me);
      check(review?.ids.includes(f.receipts[k]!.intent.id),"missing_analysis");
      results[t.to]=digest(review);
    }
  }
  return {stored,results,sent:f.receipts};
}
export function validateReview(g:Grid,by:Slot,data:Review[]){
  const expected=tickets(g).filter(t=>t.to===by);
  check(Array.isArray(data)&&data.length===new Set(expected.map(t=>t.from)).size&&
    new Set(data.map(r=>r.from)).size===data.length,"invalid_analysis");
  for(const r of data){
    const n=expected.filter(t=>t.from===r.from).length;
    check(n&&keys(r,"analysis,by,digests,from,ids")&&r.by===by&&slots.includes(r.from)&&safeText(r.analysis,1200)&&
      keys(r.digests,[...formats(g,r.from)].sort().join(","))&&Object.values(r.digests).every(hex64)&&Array.isArray(r.ids)&&r.ids.length===n&&r.ids.every(hex32)&&new Set(r.ids).size===n,"invalid_analysis");
  }
}
export function validateReports(g:Grid,e:Evidence){
  const all=tickets(g),ids=new Set<string>(),source=new Map<string,string>();
  for(const slot of slots){
    const report=e.reports[slot],reviews=e.reviews[slot];
    check(report&&reviews&&keys(report,"results,sent,stored")&&
      Object.keys(report.sent).length===all.filter(t=>t.from===slot).length&&
      Object.keys(report.stored).length===all.filter(t=>t.to===slot).length,"invalid_report");
    validateReview(g,slot,reviews);
  }
  for(const t of all){
    const key=keyOf(t),sender=e.reports[t.from]!,receiver=e.reports[t.to]!;
    const proof=sender.sent[key],review=e.reviews[t.to]!.find(r=>r.from===t.from);
    check(proof&&receiver.stored[key]===digest(proof),"receiver_mismatch");
    verifyProof(g,t,proof);
    const i=proof.intent;
    check(!ids.has(i.id)&&review&&sender.results[t.to]===digest(review)&&review.ids.includes(i.id)&&review.digests[t.kind]===i.sha256,"evidence_mismatch");
    ids.add(i.id);
    const name=t.from+"."+t.kind;
    check(!source.has(name)||source.get(name)===i.sha256,"different_source");
    source.set(name,i.sha256);
  }
  return digest({reports:e.reports,reviews:e.reviews});
}
export function rows(g:Grid,f:FileState,v:Evidence):Row[]{
  const list:Row[]=[];
  for(const t of tickets(g)){
    const k=keyOf(t);
    const verified=f.receipts[k]??v.reports[t.from]?.sent[k];
    const p=verified??f.stored[k]??f.sent[k];
    if(!p)continue;
    const {id,name,sha256,size}=p.intent;
    list.push({...t,id,name,sha256,size,path:p.path,messageId:p.messageId,
      saved:(verified??f.stored[k])?.receipt.value.saved,status:verified?"received":f.stored[k]?"stored":"sent"});
  }
  return list;
}
export function recordResult(t:Ticket,p:Proof){
  return {key:keyOf(t),bytes:p.intent.size,sha256:p.intent.sha256,receipt:canonical(p.receipt)};
}
export function reviewed(t:Ticket,by:Review[],f:FileState){
  const review=by.find(r=>r.from===t.from&&r.by===t.to);
  const sent=f.sent[keyOf(t)];
  return review&&sent&&review.ids.includes(sent.intent.id)&&review.digests[t.kind]===sent.intent.sha256;
}
