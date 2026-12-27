import {combine} from './excerpts.js';
import {withRecordDates} from './answer-dates.js';
import {asksAboutTime,recentMatches,selectEvidence,type Excerpt} from './gaps.js';
import {evidenceStage,reviewAssertions} from './assertion.js';
import {evidenceCitations} from './citations.js';
import {beijing,defaultEvidenceNotice,officialContext} from './timeline.js';
import type {EvidenceTimeline} from './types.js';

// Trusted host input only. A caller with retrieved excerpts need not append
// a second, mostly identical timeline. IPC accepts no source text or IDs.
export function answerContext(question:string,t:EvidenceTimeline,retrieved:readonly Excerpt[] = []) {
  const {entries,known,omitted}=selectEvidence(question,t,retrieved);
  const refs=[...(t.official??[]).map((_,i)=>'K'+(i+1)),...entries.map(e=>e.ref)];
  const literals=[question,t.term,...(t.official??[]).map(x=>x.definition),
    ...entries.map(e=>e.excerpt),...known.values()].join('\n');
  const cites=evidenceCitations(refs,literals);
  const official=officialContext(t,cites.key);
  const lines:string[]=[];
  const windows=entries.map(e=>{
    const match=known.get(e.ref);
    const excerpts=match===undefined?[e.excerpt]:combine(match,e.excerpt);
    return {e,excerpts,covered:excerpts.length===1 && excerpts[0]===match};
  });
  const covered=windows.filter(item=>item.covered).length;
  const extended=known.size-covered;
  const supplemented=covered<entries.length;
  const quoted=new Map<string,string>();
  let lastSchedule:string|undefined;
  for (const {e,excerpts,covered:present} of windows) {
    const label=beijing(e.occurredAt);
    // When the user already has the entire passage, keep the retrieval line
    // unchanged except where decision and status wording need separating.
    const annotate=e.stage && (!present || (supplemented &&
      (e.stage==='决策表述' || e.stage==='纪要共识' || e.stage==='进展' || e.stage==='开放')));
    const stage=annotate?(e.source==='meeting'?'':'群·')+evidenceStage(e):e.source==='meeting'?'日程':'群消息';
    // Reposts still have independent times, stages and citation keys.
    const text=excerpts.map(x=>JSON.stringify(x)).join(' … ');
    const current='['+cites.key(e.ref)+']';
    // Only adjacent, identical schedule titles may share a line. Every
    // occurrence still has its own full timestamp and citable identifier.
    if (e.source==='meeting' && text===lastSchedule) {
      lines[lines.length-1]+='、'+current+' '+label;
      continue;
    }
    lastSchedule=e.source==='meeting'?text:undefined;
    const key=e.source+' '+text,first=quoted.get(key);
    lines.push(current+' '+label+' '+stage+' '+(first?'同文 '+first:text));
    if (!first && text.length>24) quoted.set(key,current);
  }
  const subject=t.term&&supplemented&&!question.includes(t.term)?' · '+JSON.stringify(t.term):'';
  const prompt=['问题',question,'资料'+subject+'（北京时间，摘录未经认证）',
    ...(omitted?['仅给出相关摘录，不据此统计总量或断言不存在。']:[]),
    ...t.warnings.filter(w=>w!==defaultEvidenceNotice),
    ...(official.length?['正式口径优先',...official]:[]),...lines].join('\n');
  return {
    prompt,refs,omitted,
    coverage:{covered,extended,added:entries.length-known.size},
    finish(text:string) {
      const {answer,invalidRefs}=cites.decode(text);
      const warnings=reviewAssertions(answer,entries);
      const dated=asksAboutTime(question)?withRecordDates(answer,entries):answer;
      return {answer:warnings.length?[...warnings,dated].join('\n'):dated,invalidRefs};
    },
  };
}

// Direct and topic-specific asks share the same retrieval and gap check.
export function questionContext(question:string,t:EvidenceTimeline) {
  return answerContext(question,t,recentMatches(t));
}
