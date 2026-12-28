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

export const roleLabels={k:"小K",a:"A",b:"B"} as const;

// Each excerpt is taken verbatim from one verified review. Never let the
// synthesis turn pick a speaker or rewrite a quote. Full text stays in reviews.
export function reviewExcerpt(r:Pick<Review,"from"|"by"|"analysis">){
  const parts=r.analysis.split(/(?<=[。！？!?；;])|[\r\n]/u).map(t=>t.trim()).filter(Boolean);
  const content=parts.filter(t=>!/(?:任务|提案|分派|工单)\s*(?:编号|ID)/iu.test(t));
  const sentence=content.find(t=>/不符|不一致|错位|异议|质疑|未满足|偏差|缺失|反对|不同意/u.test(t)&&
    !/(?:没有|未见|无|未发现|不存在|未检测到)(?:明显|任何|数据)?(?:偏差|异议|缺失|不一致)/u.test(t))??
    content.find(t=>/建议|风险/u.test(t))??content[0]??parts[0]!;
  const chars=Array.from(sentence);
  const snippet=chars.length>100?chars.slice(0,100).join("")+"…":sentence;
  return roleLabels[r.by]+" 核对 "+roleLabels[r.from]+" 原文节选「"+snippet+"」";
}

// The independent recommendation cannot serve as the source for an opinion.
// Drop a free-form paraphrase of speakers rather than credit it to a reviewer.
export function independentAdvice(text:string){
  const attribution=/(?:\b[abk]\b|小\s*k|(?:发件|收件|评审|协作)(?:方|人|者)|声称|表示|指出|提到|主张|持异议|称[该其此这]|\S认为|\S说[过道了]?|一致(?:认为|同意|认可)|(?:一致|共同|全员|全部)(?:签收|验收|签字|通过)|达成(?:了)?共识|(?:各方|双方|三方|两方|大家)(?:均|都|一致|同意|认同|确认|建议))/iu;
  const parts=text.split(/(?<=[。！？!?])|[\r\n]+/u);
  const advice=parts.filter(line=>!attribution.test(line.normalize("NFKC")));
  if(advice.length===parts.length)return text;
  return [advice.join("").trim(),"已省略转述各方意见的语句，意见归属以原文为准。"].filter(Boolean).join("\n");
}
