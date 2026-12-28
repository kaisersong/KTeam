import {beijing} from './timeline.js';
import type {EvidenceEvent} from './types.js';

// The answer already passed through citation decoding. Only plain, resolved
// labels are eligible. Keep literals out of both citation and date matching.
function prose(answer:string) {
  let fence:string|undefined;
  const visible=answer.split('\n').map(line=>{
    const marker=/^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker?.startsWith(fence) && line.trim()===marker) fence=undefined;
      return '';
    }
    if (marker) { fence=marker; return ''; }
    if (/^(?: {4}|\t| {0,3}\[[^\]]+\]:\s*(?:https?:|<|\/|#))/.test(line)) return '';
    return line.replace(/\\.|(`+)[^`]*\1|\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s，。！？；、]+/gi,' ')
      .replace(/!?\[[^[\]]*\]\([^)]*\)|\[(?![GHK]\d)[^[\]]*\]\[[^[\]]*\]|\[[^[\]]*\]\[(?![GHK]\d)[^[\]]*\]/g,' ')
      .replace(/(?:示例|举例|例如|格式|例子|错误(?:码|编号)|example|e\.g\.)\s*[:：]?\s*\[[GH]\d+\]/gi,' ');
  }).join('\n');
  // Appending after an unfinished code block would make the note code too.
  return fence?'':visible;
}

function datesIn(text:string) {
  const found=new Set<string>();
  const dates=/(?<![\d.])(?:(\d{4})[年./-])?(\d{1,2})[月./-](\d{1,2})(?!\d|\.\d)[日号]?((?:[-~～至到–—、和及]\d{1,2}[日号]?)*[-~～至到–—、和及]\d{1,2}[日号])?/g;
  for (const [,year,month,day,rest] of text.normalize('NFKC').replace(/(?<=\d)\s*([年月日号./-])\s*(?=\d)/g,'$1').matchAll(dates)) {
    const prefix=(year?year+'-':'')+month!.padStart(2,'0')+'-';
    found.add(prefix+day!.padStart(2,'0'));
    for (const other of rest?.match(/\d+/g)??[]) found.add(prefix+other.padStart(2,'0'));
  }
  return found;
}

const heading='\n\n来源记录（北京时间）';
export function withRecordDates(answer:string,entries:readonly EvidenceEvent[]):string {
  if (entries.length<2 || answer.includes(heading)) return answer;
  const cited=new Map<string,Set<string>>();
  const body=prose(answer).replace(/([。！？;；])((?: *\[[GH]\d+\])+)[ \t]*$/gm,'$2$1');
  for (const sentence of body.split(/[。！？;；\n]/)) {
    const dates=datesIn(sentence);
    for (const [,ref] of sentence.matchAll(/\[([GH]\d+)\]/g)) {
      const seen=cited.get(ref!)??new Set<string>();
      for (const date of dates) seen.add(date);
      cited.set(ref!,seen);
    }
  }
  const records=entries.filter(e=>cited.has(e.ref) && e.ref.startsWith(e.source==='meeting'?'H':'G')
    && Number.isFinite(new Date(e.occurredAt+8*3600000).getTime()))
    .map(({ref,source,occurredAt})=>({ref,source,time:beijing(occurredAt)}));
  if (new Set(records.map(e=>e.ref)).size!==records.length) return answer;
  if (new Set(records.map(e=>e.time.slice(0,10))).size<2) return answer;
  const crossYear=new Set(records.map(e=>e.time.slice(0,4))).size>1;
  const groups=new Map<string,string[]>();
  for (const {ref,source,time} of records.sort((a,b)=>a.time.localeCompare(b.time) || a.ref.localeCompare(b.ref))) {
    const day=time.slice(0,10),seen=cited.get(ref)!;
    if (seen.has(day) || (!crossYear && seen.has(day.slice(5)))) continue;
    const label=source==='meeting'?'日程时间 '+time:'群消息日期 '+day;
    const refs=groups.get(label)??[];
    refs.push('['+ref+']');
    groups.set(label,refs);
  }
  if (!groups.size) return answer;
  const lines=Array.from(groups,([label,refs])=>
    label+' '+refs.slice(0,4).join('')+(refs.length>4?'…':''));
  let note=lines.join('；');
  // Preserve both ends of a long timeline, including the latest source.
  if (note.length>160) {
    const last=lines.pop()!;
    while (lines.length && [...lines,'…',last].join('；').length>160) lines.pop();
    note=[...lines,'…',last].join('；');
  }
  return answer+heading+' '+note;
}
