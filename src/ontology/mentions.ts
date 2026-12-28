import {safeSourceText} from './extract.js';
import type {EvidenceInput} from './evidence.js';
import type {Observation} from './types.js';

const words = new Intl.Segmenter('zh',{granularity:'word'});
const characters = new Intl.Segmenter('zh',{granularity:'grapheme'});
const generic = /^(?:工作|项目|产品|业务|会议|需求|讨论|管理|进展|沟通|汇报|培训|安排|计划|时间|相关|同步|方案|评审|分享|周会|例会|线上|视频|参加|大家|通知|邀请|今天|明天|下午|上午|平台|服务|发布|频道|版本|问题|更新|内部|专项|小组|情况|重点|开发|系统|应用|功能|对接|跟进|团队|公司|客户|测试|流程|确认|启动|周报|本周|下周|本月|下月|其他|支持|会议室|日程|日常|交流|以及|关于|进行|推进|优化|说明|总结|内容|报告|落实|资料|的|和|会)+$/u;
// Function words and common query labels can be extracted as standalone
// headings. An explicit user selection or a quoted name may still use them.
export function incidentalSubject(term:string) {
  const key=entityKey(term);
  return generic.test(key) ||
    /^(?:由于|对于|有关|针对|通过|因为|期间|之间|此前|之后|之前|目前|现在|最近|哪个|哪些|什么|分别|多少|是否|如何|怎么|何时|统计|时间线|消息|群聊|群消息|记录|会议纪要|纪要|共识|结论|决定|决策|目标|范围|日期|计划|上线|开放|建议|提到|中间)$/.test(key) ||
    /^(?:周例|评审|讨论|研讨|复盘|对齐|碰头|交流|培训|沟通|分享|晨|月|季|年)会$/.test(key) ||
    /^(?:and|or|the|for|to|of|by|from|with|is|in|on|at|as|via|into|about|within|after|before|when|over|under|between|what|how|many|out|all|are|was|were|can|will|have|has|do|did|does)$/.test(key) ||
    /^(?:\d{4}年度?|(?:\d{4}年)?(?:\d{1,2}月(?:\d{1,2}[日号])?|第?[一二三四1-4]季度|q[1-4]))$/.test(key);
}

const mixedSpace = /(?<=\p{Script=Han}) (?=[a-z])|(?<=[a-z]) (?=\p{Script=Han})/gu;

// Remove typographic padding only at Han/Latin boundaries. A line break,
// a redaction, a version separator or a space between words is significant.
function folded(text:string) {
  return text.normalize('NFKC').toLowerCase().replace(/[\t\p{Zs}]+/gu,' ').replace(mixedSpace,'');
}

export function entityKey(text:string):string {
  return folded(text.trim());
}

type Span = {start:number;end:number};

// Project a match back onto the original UTF-16 string, including variable-width
// whitespace and compatibility characters. Never return half of a grapheme.
function original(text:string,key:string,start:number,end:number):Span|undefined {
  if (text.length===key.length && text.toLowerCase()===key) return {start,end};
  let offset = 0, from = -1;
  for (const {segment,index} of characters.segment(text)) {
    const value = segment.normalize('NFKC').toLowerCase();
    if (/^[\t\p{Zs}]$/u.test(value) && key[offset]!==' ') continue;
    if (offset===start) from = index;
    offset += value.length;
    if (offset>=end) {
      if (offset===end && from>=0) return {start:from,end:index+segment.length};
      return;
    }
  }
}

// A reversible, final-word inflection is only a lookup hint. It must never
// become a key for definitions, approvals or independently named versions.
function inflection(label:string) {
  const phrase = label.normalize('NFKC').trim().replace(/[\t\p{Zs}]+/gu,' ');
  if (!/^(?:[A-Za-z]+ )*[A-Z]?[a-z]+$/.test(phrase)) return;
  const at = phrase.lastIndexOf(' ')+1;
  const word = phrase.slice(at).toLowerCase();
  if (word.length<5 || !/[aeiou]/.test(word) || /(?:[iu]s|ics)$/.test(word)) return;
  let other:string;
  if (/[^aeiou]ies$/.test(word)) other = word.slice(0,-3)+'y';
  else if (/(?:ss|sh|ch|x|zz)es$/.test(word)) other = word.slice(0,-2);
  else if (/[^s]s$/.test(word)) other = word.slice(0,-1);
  else if (/[^aeiou]y$/.test(word)) other = word.slice(0,-1)+'ies';
  else other = word+(/(?:ss|sh|ch|x|zz)$/.test(word)?'es':'s');
  if (other.length>=5) return phrase.slice(0,at).toLowerCase()+other;
}

// Don't reinterpret identifiers, possessives or neighbouring versions.
function canInflectAt(key:string,start:number,end:number) {
  return !/(?:[.\p{Script=Latin}\p{M}]|\bv\d+(?:\.\d+)*[ -])$/u.test(key.slice(0,start)) &&
    !/^(?:[\p{Script=Latin}\p{M}’']|\.[a-z]|[ ._-]?v?\d)/u.test(key.slice(end));
}

function locate(text:string,key:string,term:string,inflectedFrom?:string,strictVersion=false): Span|undefined {
  if (term.length<2 || /[\r\n\u2028\u2029]|\.\.\.|\*{2,}/u.test(term)) return;
  let boundaries: Set<number>|undefined;
  for (let at=key.indexOf(term); at>=0; at=key.indexOf(term,at+1)) {
    const end = at+term.length;
    if (strictVersion) {
      const suffix=key.slice(end,end+16);
      if (/^[ ._-]?v?\d/.test(suffix) && !/^ ?(?:\d{4}年)?\d{1,2}月/.test(suffix)) continue;
      if (/\bv\d+(?:\.\d+)*[ -]$/.test(key.slice(0,at))) continue;
    }
    if (/^[a-z\d_]/.test(term) && /[a-z\d_]/.test(key[at-1] ?? '')) continue;
    if (/[a-z\d_]$/.test(term) && /[a-z\d_]/.test(key[end] ?? '')) continue;
    if (/^\d/.test(term) && /\d\.$/.test(key.slice(Math.max(0,at-2),at))) continue;
    if (/\d$/.test(term) && /^\.\d/.test(key.slice(end,end+2))) continue;
    if (term.length<=4 && /\p{Script=Han}/u.test(term)) {
      boundaries ??= new Set([...words.segment(key)].map(part=>part.index)).add(key.length);
      if (!boundaries.has(at) || !boundaries.has(end)) continue;
    }
    const span = original(text,key,at,end);
    if (!span) continue;
    if (inflectedFrom) {
      const token = text.slice(span.start,span.end);
      if (inflection(token)!==entityKey(inflectedFrom) || !canInflectAt(key,at,end)) continue;
      // Isolated capitalized names can identify different people or brands.
      if (/^[A-Z][a-z]+$/.test(inflectedFrom) && /^[A-Z][a-z]+$/.test(token) &&
          !/[a-z] $/.test(key.slice(0,at)) && !/^ [a-z]/.test(key.slice(end))) continue;
    }
    return span;
  }
}

export function exactMentionSpan(text:string,term:string):Span|undefined {
  return locate(text,folded(text),entityKey(term));
}

export function mentionSpan(text:string,term:string,strictVersion=false):Span|undefined {
  const key = folded(text), name = entityKey(term);
  const exact = locate(text,key,name,undefined,strictVersion);
  if (strictVersion) return exact;
  if (exact) return exact;
  const variant = inflection(term);
  if (variant) return locate(text,key,variant,term);
}

// Candidate phrases must be contiguous whole words. Only spaces inside
// English names are retained; punctuation and masked text always end a window.
function phrases(key:string, wanted?:Set<string>) {
  const found = new Set<string>();
  const starts:number[] = [];
  for (const {segment,index,isWordLike} of words.segment(key)) {
    if (segment===' ' && /[a-z\d]/.test(key[index-1]??'') && /[a-z\d]/.test(key[index+1]??'')) continue;
    if (!isWordLike || !/^(?:[\p{L}\p{N}]+|\d+(?:\.\d+)+)$/u.test(segment)) {
      starts.length = 0;
      continue;
    }
    starts.push(index);
    if (starts.length>7) starts.shift();
    const end = index+segment.length;
    if (/^ ?v?\d+(?:\.|$|\D)/.test(key.slice(end,end+16))) continue;
    for (const start of starts) {
      const term = key.slice(start,end);
      if (term.length<2 || term.length>32) continue;
      if (wanted ? wanted.has(term) : /^\p{L}/u.test(term) && !generic.test(term)) found.add(term);
    }
  }
  return found;
}

type Match = {meetings:Set<number>; messages:Set<number>; exact:boolean; label?:string};

function eligible(term:string,hit:Match) {
  if (!hit.messages.size) return false;
  const repeated = hit.meetings.size>=2 && hit.messages.size>=2;
  if (term.length<4) return repeated && hit.exact && /^\p{Script=Han}+$/u.test(term);
  // Short acronyms on their own are weak evidence. A project name attached
  // to an acronym is a much stronger anchor, even on a first occurrence.
  const han = term.replace(/[a-z\d ]/g,'');
  if (/[a-z]{2,}/.test(term) && han.length>=2) return !generic.test(han);
  return term.length>=6 || hit.exact || repeated;
}

// A call covers a single freshly authorized scan. Never copy text, authority
// or participants across sources. A matching phrase only signals a mention.
export function linkMentions(rows:EvidenceInput[],records:Observation[]) {
  const index = new Map<string,Match>();
  const seen = new Set<string>();
  const texts = rows.map((row,i)=>{
    const record = records[i];
    if (!record || record.sourceId!==row.sourceId || record.kind!==row.source ||
        record.occurredAt!==row.occurredAt || (record.version && record.version!==row.version) ||
        (row.source!=='meeting' && row.source!=='message')) return;
    const id = JSON.stringify([row.source,row.scope,row.sourceId]);
    if (seen.has(id)) return;
    seen.add(id);
    const text = safeSourceText(record.text);
    if (!text) return;
    const key = folded(text);
    if (row.source==='meeting') {
      const title = entityKey(safeSourceText(record.text,true).split('\n',1)[0]!);
      for (const term of phrases(title)) {
        const hit = index.get(term) ?? {meetings:new Set<number>(),messages:new Set<number>(),exact:false};
        hit.meetings.add(i);
        hit.exact ||= title===term;
        index.set(term,hit);
      }
    }
    return {text,key};
  });
  if (!index.size) return;
  // Build aliases once from this scan's actual titles. When both spellings
  // have calendar anchors of their own, keep their evidence separate.
  const variants = new Map<string,string>();
  for (const [term,hit] of index) {
    const variant = inflection(term);
    if (!variant || inflection(variant)!==term || index.has(variant)) continue;
    for (const i of hit.meetings) {
      const {text,key} = texts[i]!;
      const span = locate(text,key,term,variant);
      if (!span) {
        hit.label = undefined;
        break;
      }
      hit.label ??= text.slice(span.start,span.end);
    }
    if (!hit.label) continue;
    variants.set(variant,term);
  }
  const wanted = new Set([...index.keys(),...variants.keys()]);
  for (const [i,source] of texts.entries()) {
    if (!source || rows[i]!.source!=='message') continue;
    for (const key of phrases(source.key,wanted)) {
      const canonical = variants.get(key);
      const hit = index.get(canonical ?? key)!;
      if (canonical && !locate(source.text,source.key,key,hit.label)) continue;
      hit.messages.add(i);
    }
  }

  const matches = [...index].filter(([term,hit])=>eligible(term,hit));
  matches.sort(([a,x],[b,y])=>Number(y.exact)-Number(x.exact) ||
    Math.min(y.meetings.size,y.messages.size)-Math.min(x.meetings.size,x.messages.size) ||
    b.length-a.length || a.localeCompare(b));
  const linked = new Map<number,string[]>();
  for (const [term,hits] of matches) {
    for (const i of [...hits.meetings,...hits.messages]) {
      const row = rows[i]!;
      const prior = linked.get(i) ?? [];
      if (prior.length>=(row.source==='message'?12:5) || prior.some(s=>s.includes(term) || term.includes(s))) continue;
      if (row.signals.some(s=>entityKey(s.term)===term)) {
        linked.set(i,[...prior,term]);
        continue;
      }
      const {text,key} = texts[i]!;
      const exact = locate(text,key,term);
      const span = exact ?? (hits.label && mentionSpan(text,hits.label));
      if (!span) continue;
      linked.set(i,[...prior,term]);
      const excerpt = text.slice(Math.max(0,span.start-40),span.end+40).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g,'');
      row.signals.push({term:exact?text.slice(span.start,span.end):hits.label!,excerpt,
        kind:'Concept',relation:'mentions',confidence:exact?0.5:0.4});
    }
  }
}

// Distinct calendar titles may name the same series even without a chat
// anchor. Keep only repeated whole-word prefixes, excluding generic labels.
export function calendarPrefixes(titles:Iterable<string>) {
  const seen=new Set<string>(),labels=new Map<string,string>();
  for (const title of titles) {
    const key=entityKey(title);
    for (const term of phrases(key)) {
      if (term.length<4 || !key.startsWith(term) || incidentalSubject(term)) continue;
      if (seen.has(term)) {
        const span=locate(title,key,term);
        if (span) labels.set(term,title.slice(span.start,span.end));
      }
      seen.add(term);
    }
  }
  return labels;
}

// A preview can hold fewer signals per row than the source actually names.
// Search for established subjects in a single pass over this authorized scan.
// Only exact, bounded mentions can supply a missing link. Never link variants
// or extend a versioned name with a shorter unversioned prefix.
export function exactSubjects(names:Iterable<string>) {
  type Node={next:Map<string,Node>;term?:string};
  const root:Node={next:new Map()};
  for (const term of names) {
    if (term.length<3 || term.length>80 || incidentalSubject(term)) continue;
    let node=root;
    for (let i=0;i<term.length;i++) {
      const ch=term[i]!;
      if (!node.next.has(ch)) node.next.set(ch,{next:new Map()});
      node=node.next.get(ch)!;
    }
    node.term=term;
  }
  return (text:string)=>{
    const names=new Set<string>(),checked=new Set<string>(),key=folded(text);
    for (let i=0;i<key.length;i++) {
      let node:Node|undefined=root;
      for (let j=i;j<key.length;j++) {
        node=node.next.get(key[j]!);
        if (!node) break;
        if (!node.term || checked.has(node.term)) continue;
        checked.add(node.term);
        if (locate(text,key,node.term,undefined,true)) names.add(node.term);
      }
    }
    return names;
  };
}
