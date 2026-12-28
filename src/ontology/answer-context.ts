import {factBoundaries} from './fact-boundaries.js';
import {combine} from './excerpts.js';
import {calendarSummary} from './calendar-summary.js';
import {withRecordDates} from './answer-dates.js';
import {asksAboutTime,recentMatches,selectEvidence,type Excerpt} from './gaps.js';
import {evidenceStage,reviewAssertions} from './assertion.js';
import {evidenceCitations} from './citations.js';
import {beijing,defaultEvidenceNotice,officialContext} from './timeline.js';
import type {EvidenceTimeline} from './types.js';

// Trusted host input only. A caller with retrieved excerpts need not append
// a second, mostly identical timeline. IPC accepts no source text or IDs.
function assemble(question:string,t:EvidenceTimeline,retrieved:readonly Excerpt[],guide:boolean) {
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
  for (const {e,excerpts,covered:present} of windows) {
    const label=beijing(e.occurredAt);
    // When the user already has the entire passage, keep the retrieval line
    // unchanged except where decision and status wording need separating.
    const annotate=e.stage && (!present || (supplemented &&
      (e.stage==='决策表述' || e.stage==='纪要共识' || e.stage==='进展' || e.stage==='开放')));
    const stage=e.calendarOrigin==='detail'?'仅日程说明或纪要提及，不能算作该主题会议':
      e.calendarOrigin==='mixed'?'日程及说明':annotate?(e.source==='meeting'?'':'群·')+evidenceStage(e):e.source==='meeting'?'日程':'群消息';
    // Reposts still have independent times, stages and citation keys.
    const text=excerpts.map(x=>JSON.stringify(x)).join(' … ');
    const current='['+cites.key(e.ref)+']';
    // A timestamp without a label can look like an untitled meeting.
    // Even for repeated titles every occurrence gets its own line.
    const key=e.source+' '+text,first=quoted.get(key);
    lines.push(current+' '+label+' '+stage+' '+(first?'同文 '+first:text));
    if (!first && text.length>(e.source==='meeting'?24:10)) quoted.set(key,current);
  }
  const subject=t.term&&supplemented&&!question.includes(t.term)?' · '+JSON.stringify(t.term):'';
  const guidance=guide && factBoundaries(question,windows.flatMap(w=>w.e.source==='message'?w.excerpts:[]));
  const calendar=calendarSummary(question,t,entries,cites.key);
  const calendarsKept=omitted && entries.some(e=>e.source==='meeting') &&
    t.entries.every(e=>e.source!=='meeting' || entries.includes(e));
  const prompt=['问题',question,...(guidance?[guidance+'。']:[]),'资料'+subject+'（北京时间，摘录未经认证）',
    ...(omitted?[calendarsKept?'日程条目均保留，群消息仅给出相关摘录，不据此统计消息总量或断言不存在。':'仅给出相关摘录，不据此统计总量或断言不存在。']:[]),
    ...t.warnings.filter(w=>w!==defaultEvidenceNotice),
    ...(official.length?['正式口径优先',...official]:[]),...lines,...(calendar?[calendar]:[])].join('\n');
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

export function answerContext(question:string,t:EvidenceTimeline,retrieved:readonly Excerpt[] = []) {
  return assemble(question,t,retrieved,false);
}

// Direct and topic-specific asks share the same retrieval and gap check.
export function questionContext(question:string,t:EvidenceTimeline) {
  return assemble(question,t,recentMatches(t),true);
}
