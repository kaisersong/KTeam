import {presentReview,reviewScope,reviewVerdict,reviewProseAllowed,preflightAdvice,type ReviewScope} from './aimp-review.js';
import {record} from '../errors.js';
import type {CollaborationJob} from '../protocol/aimp-network.js';
import {plainAimpText} from './aimp-assistant-turn.js';

// A review is the other author's suggestion. Neither a review nor the draft it
// refers to can establish what the author ultimately recommended.
function sentences(value:string){
 return plainAimpText(value).split(/(?<=[。！？])|\n+/u).map(s=>s.trim()).filter(Boolean);
}

// Do not publish group endorsements from a single model. This also covers an
// answer that contradicts its own cited evidence. Quotes are always taken
// from the authenticated revisions, never from model-provided prose.
const endorsement=/(?:达成.{0,5}共识|已无分歧|并无分歧|没有.{0,8}分歧|不再.{0,8}分歧|一致(?:认为|同意|支持|主张|建议|通过)|(?:观点|意见|结论|立场|主张|看法|口径)(?:已|完全|基本|趋于|高度)*一致|consensus|unanim|bothagree|inagreement)/iu;
const group=/(?:双方|两(?:人|位|稿|方|份)|二者|彼此|全体|[aA][与和、+][bB]).{0,18}(?:(?<!不)一致|共识|无分歧|无异议|(?:均|都|共同|一起|同时)(?:已)?(?:将|把|改|提议|赞成|反对|倾向|要求|同意|接受|支持)|(?:认可|认同|同意|赞同|统一|相同|趋同|支持|主张|采纳|收敛|接受|建议|认为|确认|选择|改为|改成))/iu;
function independent(value:unknown,scope:ReviewScope){
 if(typeof value!=='string'||!value.trim())return '';
 return sentences(value).filter(s=>{
  const t=s.normalize('NFKC').replace(/[\s*_~`#\u200b-\u200f\ufeff]/gu,'');
  return !endorsement.test(t)&&!group.test(t)&&reviewProseAllowed(s,scope);
 }).join('\n');
}

function cite(lines:string[],ref:unknown,scope:ReviewScope){
 const refs=Array.isArray(ref)?ref:[ref];
 const valid=refs.length>0&&refs.length<=2&&refs.every(n=>Number.isSafeInteger(n)&&n>=1&&n<=lines.length);
 const chosen=valid?[...new Set<number>(refs)].sort((a,b)=>a-b).map(n=>lines[n-1]!):lines;
 const safe=(line:string)=>reviewProseAllowed(line,scope,true);
 const selected=chosen.filter(safe);
 const excerpts=selected.length?selected:lines.filter(safe);
 return excerpts.length?'「'+excerpts.join(valid?' […] ':'\n')+'」':'请查看原修订稿。权限方向以预检说明为准。';
}

export function collaborationSummary(job:Pick<CollaborationJob,'goal'|'members'>){
 const scope=reviewScope(job.goal);
 const sources=job.members.map((m,i)=>({slot:i===0?'A':'B',address:m.address,lines:sentences(m.revision!)}));
 const input=JSON.stringify({goal:job.goal,finalPositions:sources.map(({slot,lines})=>({slot,lines}))});
 function render(raw:string){
  const answer=plainAimpText(raw);
  let data:Record<string,unknown>={};
  try{data=record(JSON.parse(answer.replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'')));}catch{/* Preserve both sources if the response has no reliable structure. */}
  const quotes=sources.map(({slot,address,lines})=>slot+' · '+address+'\n'+cite(lines,data[slot],scope));
  const sections=([['decision','小K建议'],['tradeoff','分歧与取舍'],['deliverable','交付意见'],['limits','核验条件与风险']] as const)
   .flatMap(([key,title])=>{
    const value=independent(data[key],scope);
    return value?[title+'\n'+value]:[];
   });
  if(!sections.length)sections.push('小K未能给出可核对的独立建议，请对照下方修订稿。');
  const verdict=reviewVerdict(scope,{...data,reason:independent(data.reason,scope)});
  if(verdict){
   const reason=independent(data.reason,scope);
   const intro=['小K建议',verdict,reason,independent(data.decision,scope)].filter(Boolean).join('\n');
   const text=[intro,'两份修订稿原文摘录',...quotes,...sections.filter(s=>!s.startsWith('小K建议\n')),
    scope.preflight?preflightAdvice():''].filter(Boolean).join('\n\n');
   return presentReview(job.goal,text);
  }
  return [sections[0],'两份修订稿原文摘录',...quotes,...sections.slice(1)].join('\n\n');
 }
 return {input,render};
}
