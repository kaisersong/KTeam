import {KTeamError} from '../errors.js';
import {evidenceStage,reviewAssertions} from './assertion.js';
import {evidenceCitations} from './citations.js';
import {beijing,defaultEvidenceNotice,officialContext} from './timeline.js';
import type {EvidenceEvent,EvidenceTimeline} from './types.js';

type Excerpt=Pick<EvidenceEvent,'ref'|'source'|'excerpt'|'occurredAt'>;

// These are two views of an already verified source in one scan. Never merge
// across records by text similarity: separate witnesses must remain citable.
function combine(primary:string,extra:string) {
  if (primary.includes(extra)) return [primary];
  if (extra.includes(primary)) return [extra];
  // Do not invent a continuous quote across two different windows.
  return [primary,extra];
}

// Trusted host input only. A caller with retrieved excerpts need not append
// a second, mostly identical timeline. IPC accepts no source text or IDs.
export function answerContext(question:string,t:EvidenceTimeline,retrieved:readonly Excerpt[] = []) {
  const entries=new Map(t.entries.map(e=>[e.ref,e]));
  if (entries.size!==t.entries.length) throw new KTeamError('ontology_source_changed',409);
  const known=new Map<string,string>();
  for (const row of retrieved) {
    const verified=entries.get(row.ref);
    if (!verified || verified.source!==row.source || verified.occurredAt!==row.occurredAt ||
        (known.has(row.ref)&&known.get(row.ref)!==row.excerpt)) throw new KTeamError('ontology_source_changed',409);
    known.set(row.ref,row.excerpt);
  }
  const refs=[...(t.official??[]).map((_,i)=>'K'+(i+1)),...entries.keys()];
  const literals=[question,t.term,...(t.official??[]).map(x=>x.definition),
    ...t.entries.map(e=>e.excerpt),...known.values()].join('\n');
  const cites=evidenceCitations(refs,literals);
  const official=officialContext(t,cites.key);
  const lines:string[]=[];
  const quoted=new Map<string,string>();
  let covered=0,extended=0;
  for (const e of entries.values()) {
    if (!e.ref.startsWith(e.source==='meeting'?'H':'G')) throw new KTeamError('ontology_source_changed',409);
    const matched=known.get(e.ref);
    const excerpts=matched===undefined?[e.excerpt]:combine(matched,e.excerpt);
    if (matched!==undefined) {
      if (excerpts.length===1 && excerpts[0]===matched) covered++;
      else extended++;
    }
    const label=beijing(e.occurredAt);
    // When the user already has the entire passage, keep the retrieval line
    // unchanged. Only label new material with its inferred stage.
    const annotate=e.stage && !(excerpts.length===1 && excerpts[0]===matched);
    const stage=annotate?(e.source==='meeting'?'':'群·')+evidenceStage(e):e.source==='meeting'?'日程':'群消息';
    // Reposts still have independent times, stages and citation keys.
    const text=excerpts.map(x=>JSON.stringify(x)).join(' … ');
    const current='['+cites.key(e.ref)+']',first=quoted.get(text);
    lines.push(current+' '+label+' '+stage+' '+(first?'同文 '+first:text));
    if (!first && text.length>24) quoted.set(text,current);
  }
  const subject=t.term&&covered<entries.size&&!question.includes(t.term)?' · '+JSON.stringify(t.term):'';
  const prompt=['问题',question,'资料'+subject+'（北京时间，摘录未经认证）',
    ...t.warnings.filter(w=>w!==defaultEvidenceNotice),
    ...(official.length?['正式口径优先',...official]:[]),...lines].join('\n');
  return {
    prompt,refs,
    coverage:{covered,extended,added:entries.size-known.size},
    finish(text:string) {
      const {answer,invalidRefs}=cites.decode(text);
      const warnings=reviewAssertions(answer,t.entries);
      return {answer:warnings.length?[...warnings,answer].join('\n'):answer,invalidRefs};
    },
  };
}
