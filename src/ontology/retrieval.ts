import {entityKey} from './mentions.js';

const dayInBeijing=(at:number)=>new Date(at+8*3600000).toISOString().slice(0,10);
type Window={from:number;to:number;year?:number;endYear?:number};

// Keep omitted years relative to the records, never to the machine clock.
// A date in the text is a search hint, not a replacement for the source time.
function windows(question:string) {
  const query=question.normalize('NFKC').replace(/(?<=\d)\s+(?=[年月日号])/g,'')
    .replace(/(?<![\d月])((?:\d{1,2}\s*[、,和与及]\s*)+\d{1,2})月/g,
      (_,list:string)=>list.match(/\d+/g)!.map(m=>m+'月').join('、'))
    .replace(/(?<![一二三四五六七八九十])(十[一二]?|[一二三四五六七八九])月/g,
      (_,m)=>String(' 一二三四五六七八九十'.indexOf(m[0])+(m[1]?' 一二'.indexOf(m[1]):0))+'月')
    .replace(/(\d{4})[-/.](\d{1,2})(?:[-/.](\d{1,2}))?(?!\d)/g,
      (_,year,month,day)=>year+'年'+month+'月'+(day?day+'日':''))
    .replace(/(?<![\d.])(\d{1,2})\/(\d{1,2})(?![\d.])/g,'$1月$2日')
    .replace(/(?<![\d月])(\d{1,2})\s*(至|到|[-~–—])\s*(?=\d{1,2}月)/g,'$1月$2')
    .replace(/(\d{1,2})月((?:\s*\d{1,2}[日号]?\s*[、,和与及])+\s*\d{1,2}[日号])/g,
      (_,month,list:string)=>list.match(/\d+/g)!.map(d=>month+'月'+d+'日').join('、'))
    .replace(/(?:第?([一二三四1-4])季度|\bQ([1-4])\b)/gi,(_,cn,en)=>{
      const n=Number(en||cn)||' 一二三四'.indexOf(cn);
      return (n*3-2)+'月至'+(n*3)+'月';
    })
    .replace(/(?<!\d)(\d{4})年\s*(?:至|到|[-~–—])\s*(\d{4})年(?!\s*\d{1,2}月)/g,'$1年1月至$2年12月')
    .replace(/(?<!\d)(\d{4})年(?!\s*\d{1,2}月)/g,'$1年1月至12月');
  const pattern=/(?<!\d)(?:(\d{4})年\s*)?(1[0-2]|0?[1-9])月(?:\s*(3[01]|[12]\d|0?[1-9])(?!\d)[日号]?)?(?:\s*(?:至|到|[-~–—])\s*(?:(\d{4})年\s*)?(?:(1[0-2]|0?[1-9])月)?\s*(?:(3[01]|[12]\d|0?[1-9])(?!\d)[日号]?)?)?/g;
  const ranges:Window[]=[];
  let last=0,leftover='',invalid=false;
  for (const match of query.matchAll(pattern)) {
    const [,y,m,d,y2,m2,d2]=match;
    const from=Number(m)*100+Number(d||1);
    const to=Number(m2||m)*100+Number(d2||(m2?'31':d||'31'));
    const shared=/^[、,和及与\s]+$/.test(query.slice(last,match.index));
    const year=y?Number(y):shared?ranges.at(-1)?.endYear:undefined;
    const endYear=y2?Number(y2):year && year+Number(to<from);
    const valid=(year:number|undefined,month:string,day:string|undefined)=>
      !day || Number(day)<=new Date(Date.UTC(year||2000,Number(month),0)).getUTCDate();
    invalid ||= !valid(year,m!,d) || !valid(endYear,m2||m!,d2) || (!m2 && to<from) ||
      !!(year && endYear && (year>endYear || year===endYear && to<from));
    ranges.push({from,to,year,endYear});
    leftover+=query.slice(last,match.index)+' ';
    last=match.index+match[0].length;
  }
  leftover+=query.slice(last);
  // Never turn an unsupported qualifier into a count for a broader period.
  const unresolved=invalid || /今天|昨天|前天|明天|后天|最近|近日|近期|[上本下这当](?:个)?(?:周|月|季度|星期)|[去今明前后]年|之前|之后|以前|以后|以来|截至|截止|[上中下]旬|[上下]半年|月[初末底]|年[初末底]/.test(query)
    || /近\s*[\d一二三四五六七八九十几]+|(?:过去|未来|前|后)\s*[\d一二三四五六七八九十几]+\s*(?:个)?[天日周月年]|(?:星期|周)[一二三四五六日天]/.test(query)
    || /\b(?:last|this|next|past)\s+(?:\d+\s+)?(?:day|week|month|year)/i.test(query)
    || /[零〇一二三四五六七八九十\d]+\s*(?:年|月|日(?!程)|号|季度)|\bQ\d+\b/i.test(leftover);
  return {ranges,unresolved};
}

export function unresolvedDates(question:string) {
  return windows(question).unresolved;
}

export function hasRequestedDates(question:string) {
  return windows(question).ranges.length>0;
}

export function requestedDates(question:string) {
  const {ranges}=windows(question);
  return (at:number)=>{
    if (!ranges.length) return true;
    const date=dayInBeijing(at);
    const year=Number(date.slice(0,4)),md=Number(date.slice(5).replace('-',''));
    return ranges.some(r=>{
      if (r.year && r.endYear) return year*10000+md>=r.year*10000+r.from && year*10000+md<=r.endYear*10000+r.to;
      return r.from<=r.to ? md>=r.from && md<=r.to : md>=r.from || md<=r.to;
    });
  };
}

const segmenter=new Intl.Segmenter('zh',{granularity:'word'});
const filler=/^(?:有何|多少|哪些|什么|如何|怎么|请问|能否|是否|分别|几个|几次|几场|几条|几天|日程|会议|群聊|消息|提到|记录|时间|日期|有关|关于|相关|期间|之前|之后|其中|以及|统计|安排|情况|最近|何时|哪天|具体|目前|这个|那个|the|with|from|what|when|which|how|many|and|for|are|was|were)$/i;

// Word matches are stronger than adjacent Han pairs. The latter keep rare
// compounds searchable even when word segmentation differs across contexts.
function tokens(text:string) {
  const parts=new Map<string,number>();
  const key=entityKey(text);
  for (const {segment,isWordLike} of segmenter.segment(key)) {
    if (isWordLike && segment.length>=2 && /\p{L}/u.test(segment) && !filler.test(segment))
      parts.set(segment,3);
  }
  for (const [,pair] of key.matchAll(/(?=(\p{Script=Han}{2}))/gu))
    if (!parts.has(pair!) && !filler.test(pair!)) parts.set(pair!,1);
  return parts;
}

// Compact, lossy ranking hints. A collision can change priority only. Inclusion
// and excerpts still require a fresh authorized read and a matching subject.
function fingerprint(word:string) {
  let n=0;
  for (let i=0;i<word.length;i++) n=Math.imul(n^word.charCodeAt(i),16777619);
  return n;
}

export function rankingHints(text:string) {
  return new Set([...tokens(text).keys()].map(fingerprint));
}

export function focusWords(question:string,term:string) {
  const subject=entityKey(term);
  const words=tokens(subject?entityKey(question).replaceAll(subject,' '):question);
  return [...words].filter(([word])=>!subject.includes(word)).map(([word,weight])=>({word,weight,key:fingerprint(word)}));
}

export function refersToCalendar(question:string) {
  return /日程|会议|开会|例会|周会|月会|(?:评审|沟通|研讨|讨论|协调|专题|复盘|分享|交流|碰头|对齐|晨|年|季)会|几场|场次|会邀|标题|calendar|meetings?/i.test(question);
}

export function asksCalendarCensus(question:string) {
  return refersToCalendar(question) && /多少|几[个场次天条项回]|统计|总数|场次|次数|各有|全部|所有|分别|列[举出]|日期|哪[几些天]|每[个月次]|各月|how many/i.test(question);
}

// A date in a second question about chat is not a second calendar window.
// Keep short follow-ups such as "2月呢" with their original subject.
export function calendarScope(question:string) {
  const parts=question.normalize('NFKC').split(/[?。!;\n]+/);
  return parts.flatMap(part=>{
    if(!/群|聊天|消息|发言|纪要/.test(part))return [part];
    return part.split(',').filter(clause=>refersToCalendar(clause) ||
      ((hasRequestedDates(clause)||unresolvedDates(clause)) && !/群|聊天|消息|发言|纪要/.test(clause)));
  }).join(' ');
}

type Link={sourceId:string;source:string;occurredAt:number};
export function priorities<T extends Link>(items:T[],question:string,term:string,hints?:Map<string,Set<number>>) {
  const words=focusWords(question,term);
  const within=requestedDates(question);
  const census=asksCalendarCensus(question);
  const mixed=census && (/群聊|消息|发言|纪要|讨论(?!会)|说[了过]|进展|结论|反馈|提到|聊天|群[里内中]|记录里/.test(question) ||
    question.split(/[;；。?？！!\n]/).some(part=>!refersToCalendar(part) && /怎么|如何|什么|谁|原因|是否|结果/.test(part)));
  const scores=new Map<T,number>();
  for (const item of items) {
    const keys=hints?.get(item.sourceId);
    scores.set(item,keys?words.reduce((n,w)=>n+(keys.has(w.key)?w.weight:0),0):0);
  }
  const ordered=[...items].reverse().sort((a,b)=>scores.get(b)!-scores.get(a)!);
  const selected=new Set<T>();
  if (mixed) {
    // A second question about the conversation still needs a witness
    // when the calendar alone would consume every verification slot.
    const messages=ordered.filter(item=>item.source==='message');
    const best=messages.find(item=>within(item.occurredAt))??messages[0];
    if (best) selected.add(best);
  }
  function cover(pool:T[]) {
    if (!pool.length) return;
    // Give each month and source a question-relevant witness before spending
    // the rest of the budget on same-day repeats from a busy conversation.
    function representatives(rows:T[],width:7|10) {
      const seen=new Set<string>();
      for (const item of rows) {
        const bucket=dayInBeijing(item.occurredAt).slice(0,width)+item.source;
        if (!seen.has(bucket)) selected.add(item);
        seen.add(bucket);
      }
    }
    if (census) {
      const meetings=pool.filter(item=>item.source==='meeting');
      representatives(meetings,7);
      for (const item of meetings) selected.add(item);
    }
    representatives(pool,7);
    const history=[...pool].sort((a,b)=>a.occurredAt-b.occurredAt);
    selected.add(history[0]!);
    selected.add(history.at(-1)!);
    const remaining=new Set(words.map(w=>w.key));
    for (const item of pool) {
      if (!remaining.size || !scores.get(item)) break;
      const keys=hints?.get(item.sourceId);
      for (const key of remaining) if (keys?.has(key)) {
        selected.add(item);
        remaining.delete(key);
      }
    }
    representatives(pool,10);
    for (const item of pool) selected.add(item);
  }
  const inside:T[]=[],outside:T[]=[];
  for (const item of ordered) (within(item.occurredAt)?inside:outside).push(item);
  cover(inside);
  cover(outside);
  return [...selected];
}
