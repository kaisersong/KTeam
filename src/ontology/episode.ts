import {reportsExecution} from './assertion.js';
import {safeSourceText} from './extract.js';
import {exactMentionSpan,mentionSpan} from './mentions.js';
import {focusWords} from './retrieval.js';
import type {Observation} from './types.js';

const minutes = /纪要|会议小结|会议结论|会上结论|会后同步|会议记录|会议要点|会议决议|会议共识/;
const consensus = /达成(?:了)?(?:一致|共识)|形成(?:了)?(?:共识|决议)|一致(?:认为|决定|同意|通过)|共识|会议决定|会议决议|决议如下|一致意见|会上(?:决定|确定|敲定)/;
const meeting = /例会|周会|月会|会议|会邀|开会|评审会|研讨会|沟通会|碰头会|对齐会|讨论会/;
const period = /Q[1-4]|[一二三四1-4]季(?:度)?|本季度|下季度|上半年|下半年|年度/i;
const question = /\?|难道|谁说|何以|何曾|凭什么|岂(?:能|不)|怎能|怎么能|是否|能否|可否|请问|有没有|是不是|何时|什么时候|[吗么呢](?:$|[。!;])/;
const pending = /待(?:定|确认|敲定|批准|拍板|核实|讨论|评估)|暂定|还(?:没|未)定|未(?:定|确认|敲定|达成|形成)|尚无结论|征求意见|讨论稿|草案|请.{0,8}确认/;
const proposal = /建议|提议|考虑|倾向于|要不|希望|如果|假如|不妨|可以尝试/;
const negative = /(?:未|不|没|无|并非|禁止|不能|无需|不要|不再)(?:有|能|曾|予|再|计划|决定|对外|确认|正式|全面|同意|允许){0,3}(?:取消|改期|推迟|延期|延后|调整|开放|开通|发布|上线|完成|通过|决定|批准|授权|同意|采纳|达成|共识|结论|排期|启动|支持|执行)/;
const planned = /计划|打算|预计|拟于|拟在|拟将|拟定|准备|即将|将于|将会|后续(?:会|将|可)|很快(?:就)?(?:会|可以)|尽快(?:上线|推进)|下一步|争取|有望|将.{0,12}(?:上线|发布|开放|开通|启动|完成|推进|取消|延期)/;
const schedule = /定于|排期|安排在|召开|参会|会议通知|会议邀请|开会时间|会议时间|会邀/;
const when = /今天|明天|后天|今晚|上午|下午|晚上|下周|周[一二三四五六日天]|星期|\d{1,2}(?:点|月|日|号|:\d\d)/;
const rescheduled = /改期|改至|(?:会议|开会)时间(?:调整|变更)|调整到|调整至|延期|顺延|延后|推迟|延至|改到|提前(?:到|至)|改在/;

// Coarse vocabulary shared by the query and source index. These are search
// cues only. Classify the verified passage independently before displaying it.
const cues=[minutes,consensus,pending,negative,proposal,planned,schedule,rescheduled,
  /取消|撤销|停开|作废/,/审批|批准|拍板|通过|决策|决定|决议|获批/,
  /完成|执行|落实|落地|交付|上线|进度|进展/,/反馈|意见|评价|建议/];
export function intentKeys(value:string){
  return cues.flatMap((pattern,i)=>pattern.test(value)?[i+1]:[]);
}

// A stage describes the wording of one source, never a permission or an executed decision.
function classify(kind:Observation['kind'],heading:string,body:string) {
  if (kind==='meeting') return '会议日程';
  if (kind==='document') return '文档';
  const context = heading+' '+body;
  if (question.test(context)) return '疑问';
  if (pending.test(context)) return '待确认';
  if (proposal.test(context)) return '建议';
  if (negative.test(context)) return '否定';
  if (/(?:计划|拟|打算|预计|准备|可能|将于).{0,12}(?:取消|改期|延期|推迟)/.test(body)) return '计划';
  if (/取消|撤销|停开|不再召开|暂停召开/.test(context)) return '取消';
  if (rescheduled.test(context) || (/改为|提前|调整为|变更为/.test(body)&&when.test(body))) return '改期';
  if (consensus.test(context)) return '纪要共识';
  if (/决定|决议|已(?:经)?(?:敲定|拍板|批准|同意)|获批/.test(body)) return '决策表述';
  if (planned.test(body) || (/已(?:经)?安排|安排在|定于/.test(body) && !meeting.test(body))) return '计划';
  if (/已.{0,12}开放|正式开放|开放(?:申请|报名|试用|体验|使用)|现已开通|对外开放|全面开放/.test(body)) return '开放';
  if (/已经|已(?:完成|上线|发布|交付|支持|开启|启动|更新|修复)|正式(?:上线|发布|启动)|进展|上线公告|发布公告|群公告|发布了|完成了|现已/.test(body) || reportsExecution(body)) return '进展';
  if (minutes.test(context)) return '会议纪要';
  if (schedule.test(context) || meeting.test(context)&&when.test(context)) return '排期';
  if (period.test(context) && context.includes(':') && !/统计|总结|复盘|回顾|结果/.test(context)) return '计划';
  return '讨论';
}

// NFKC normalizes parentheses and full-width punctuation. A decimal in a version
// or target value is not a list marker. Some connectors flatten line breaks.
const marker = /(?:^|[\s。;!?]|(?<!\d):)(?:\d{1,2}[、)]|\d{1,2}\.(?!\d)|[一二三四五六七八九十]{1,3}、|\((?:\d{1,2}|[一二三四五六七八九十]{1,3})\)|【\d{1,2}】|[-*•] )/gu;
const continuation = /^(?:更正|修正|改为|例外|补充说明|其中|目标|计划|口径|具体|对此|该项|预计|本季|下季|截至|截止|原定|现改|改期|后续|要求|负责人|时间|已确认|尚未|暂定|待确认|建议|调整为|增长|达到|提升|从\d|由\d|\d+%)/;
const headingCue = (s:string) => minutes.test(s)||meeting.test(s)||period.test(s)||consensus.test(s);
const endOfSentence = /(?:[。!?;]+|(?<!\.)\.(?=\s|$)) *\n?|\n/gu;
const cutsOf = (text:string) => Array.from(text.matchAll(endOfSentence),m=>m.index+m[0].length);
const excerptLimit = 240;

const words = new Intl.Segmenter('zh',{granularity:'word'});
const boilerplate = /^(?:进展|进度|取消|上线|发布|开放|计划|延期|确认|决定|建议|安排|项目|服务|系统|平台|业务|产品|工作|需求|问题|方案|评审|讨论|支持|调整|完成|已经|正在|必须|需要|可以|仍然|相关|我们|他们|the|for|and|this|that|with|was|will|are)$/i;
const refersBack = /^(?:[他她它]|该(?:组|方|团队|公司|部门|机构|项目|产品|系统|服务|设备|方案|计划|项)|其(?!中|余|他|它|次|实|一|二|三)|上述|前述|以上|因此|为此|由此|这(?:一|项|些|个|种|条|部分)|此(?:项|条|限制|要求|条件)|在此基础上|否则)/;
const qualifier = /^(?:这(?:就|也|难道|岂|怎么|能算|意味着|等于|代表)|对此(?:有疑问|存疑|不认同)|但(?:是)?|不过|仅(?:限|供|在|对|当|可|适用)|只(?:限|在|有|对|适用)|除非|前提是|条件是|仍需|尚需|暂不|不含|不包括|不代表|并非|不得)/;
const itemNumber = /^(?:\d{1,2}[、).]|[一二三四五六七八九十]{1,3}、|\([\d一二三四五六七八九十]{1,3}\)|【\d{1,2}】|[-*•] ) */u;
const labelLine = /^(?:《[^》\n]{1,36}》|[^。!?;:]{1,36}:|【[^】]{1,36}】|#{1,4} .{1,36}|[\p{L}\d ]{1,24}(?:组|队|部|团队|部门|公司|中心|机构|平台|分部|项目|进展|动态|情况|反馈|安排|计划|规划|方案))$/u;
const masked = /…|\.{3,}|\*{2,}/;

// Use word boundaries, including technical compounds that the segmenter
// returns as two consecutive Han characters. Status words alone don't link text.
function subjects(text:string) {
  const found=new Set<string>();
  let single='';
  for (const {segment,isWordLike} of words.segment(text.toLowerCase())) {
    if (/^\p{Script=Han}$/u.test(segment)) {
      if (single && !boilerplate.test(single+segment)) found.add(single+segment);
      single=segment;
      continue;
    }
    single='';
    if (!isWordLike || !/\p{L}/u.test(segment) || segment.length<2 || boilerplate.test(segment)) continue;
    if (!meeting.test(segment) && !planned.test(segment) && !when.test(segment) && !rescheduled.test(segment))
      found.add(segment);
  }
  return found;
}

// A shared object (e.g. two teams servicing the same equipment) does
// not establish a shared actor. Use only explicit source wording as a veto.
function actor(line:string) {
  const text=line.trim().replace(itemNumber,'').replace(/^(?:另外|但是|而|但) */,'');
  // Punctuation, possessives and sequence markers do not establish an
  // actor. Splitting there discards the rest of a procedure or condition.
  if (/^(?:已|尚|未|先|再|然后|其次|最后|同时|请|决定|暂停|负责|安排|确认|要求|是否|能否|可否|请问|(?:新|旧|原)(?:版|设备|材料|系统|方案|部件))/.test(text)
      || continuation.test(text) || refersBack.test(text) || qualifier.test(text) || when.test(text.slice(0,2))) return;
  const subject=text.match(/^([\p{L}\d _-]{1,24}?)(?:已|尚未|未能|计划|准备|预计|拟于|将|正在|负责|表示|提出|决定|建议|确认|宣布|取消|完成|推迟|批准|启动|暂停|提供|要求|反馈|安排|推进|开展|提交|发布|上线|交付)/u)?.[1]?.trim();
  if (subject && subject.length>1 && !question.test(subject) && !/[的于在对由到及向]$/.test(subject)) return subject;
  return text.match(/^[\p{L}\d _-]{1,16}?(?:公司|小组|团队|部门|中心|分部|队|组|方)/u)?.[0];
}

function differentActor(left:string,right:string) {
  const a=actor(left),b=actor(right);
  return !!a && !!b && a!==b;
}

function related(left:string,right:string) {
  if (!left || !right || left.length+right.length>excerptLimit || masked.test(left) || masked.test(right)) return false;
  if (differentActor(left,right)) return false;
  if (refersBack.test(right) || qualifier.test(right)) return true;
  const terms=subjects(left);
  return terms.size>0 && [...subjects(right)].some(x=>terms.has(x));
}

function headingOf(prefix:string) {
  const scope=prefix.split(/\n\n|…|\.{3,}|\*{2,}/u).at(-1)!;
  // A standalone section label can govern several sentences or list items.
  const labels=scope.trim().split('\n').reverse();
  const index=labels.findIndex(line=>!itemNumber.test(line)&&labelLine.test(line));
  if (index>=0) {
    // Only an adjacent, explicit parent heading can qualify a plan. A peer
    // heading, paragraph break or redaction cannot establish ownership.
    const local=labels[index]!,parent=labels[index+1];
    if (parent && /(?:计划|规划|方案|项目)[》】]?:?$/.test(local) && !itemNumber.test(parent)
        && /^(?:【)?[\p{L}\d _-]{1,24}(?:组|队|部|团队|部门|公司|中心|机构|平台|分部)】?:?$/u.test(parent))
      return parent+' '+local+' ';
    return local+' ';
  }
  const lines=scope.trim().split(/(?<=[。!?;\n])/u);
  let heading='';
  for (const raw of lines.slice(0,3)) {
    const line=raw.trim();
    if (!line || /^(?:各位|大家)(?:同事)?好[!,]?$/.test(line)) continue;
    if (line.length+heading.length>84 || !headingCue(line) || masked.test(line)) break;
    if (/[。!?;]$/.test(line) && !minutes.test(line) && !consensus.test(line)) break;
    heading+=line+' ';
  }
  // Semicolon-separated objectives can belong to a later quarter or half year.
  const periods=Array.from(scope.matchAll(/(?:^|[。;\n]) *([^。;\n:]{0,18}(?:Q[1-4]|[一二三四1-4]季度|[上本下]季度|[上下]半年)[^。;\n:]{0,8}:)/giu));
  const label=periods.at(-1)?.[1];
  return label&&!meeting.test(heading)?label+' ':heading;
}

// Keep complete sentences around the hit when possible. Only a single oversized
// sentence needs a character window. Both types of omission have a visible marker.
function bounded(block:string, start:number, end:number, limit:number) {
  if (block.length<=limit) return block;
  const cuts=[0,...cutsOf(block),block.length];
  const left=cuts.findIndex(n=>n>start)-1;
  const right=cuts.findIndex(n=>n>=end);
  let a=cuts[left]!,b=cuts[right]!;
  let keep='';
  if (b-a>limit-2) {
    // Preserve a source-attributed subject even if the middle of a long
    // sentence must be omitted. Never recover it from a different sentence.
    const sentence=block.slice(a,b);
    const who=actor(sentence);
    const boundary=who ? sentence.indexOf(who)+who.length : 0;
    const modality=sentence.slice(boundary).match(/^(?:计划|预计|拟于|将于|准备|建议|决定|尚未|未能|暂不|负责|表示|已完成|已取消|已批准)/)?.[0];
    const prefix=who ? sentence.slice(0,boundary+(modality?.length??0)) : '';
    if (prefix && prefix.length<=32 && start-a>48+prefix.length && !masked.test(block.slice(a,start))) keep=prefix;
    const width=limit-2-keep.length;
    a=Math.max(a,Math.min(start-48,b-width));
    if (a+width<end) a=end-width;
    b=a+width;
  } else {
    for (const n of cuts.slice(right+1)) {
      if (n-a>limit-2) break;
      b=n;
    }
    for (const n of cuts.slice(0,left).reverse()) {
      if (b-n>limit-2) break;
      a=n;
    }
  }
  const piece=block.slice(a,b).trim().replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g,'');
  return keep+(a?'…':'')+piece+(b<block.length?'…':'');
}

function ordinal(value:string) {
  const digit=(s:string)=>' 一二三四五六七八九'.indexOf(s);
  if (/^\d+$/.test(value)) return Number(value);
  const [tens,ones]=value.split('十');
  return ones===undefined ? digit(value) : (tens?digit(tens):1)*10+(ones?digit(ones):0);
}

function sectionEnd(text:string) {
  const maskedAt=text.search(/\n\n|…|\.{3,}|\*{2,}/u);
  const end=maskedAt<0?text.length:maskedAt;
  for (const match of text.slice(0,end).matchAll(/\n([^\n]+)/gu)) {
    const line=match[1]!.trim();
    if (!itemNumber.test(line) && labelLine.test(line)) return match.index;
  }
  return end;
}

// A query may refer to an item by number or by its subject. A heading
// licenses that lookup only inside its own contiguous, unmasked list.
function matchingItem(text:string,markers:number[],term:string,query:string,governs:boolean,strictVersion:boolean) {
  const words=focusWords(query,term);
  const wanted=query.normalize('NFKC').match(/第\s*([一二三四五六七八九十\d]{1,3})\s*[项条点]/)?.[1];
  let best:{start:number;end:number;score:number}|undefined;
  for (const [i,at] of markers.entries()) {
    const raw=text.slice(at,markers[i+1]);
    const boundary=sectionEnd(raw);
    const item=raw.slice(0,boundary);
    const direct=mentionSpan(item,term,strictVersion);
    if (governs || direct) {
      const number=item.match(/^[(【]?([一二三四五六七八九十\d]{1,3})[、).】]/)?.[1];
      const numbered=wanted && number && ordinal(wanted)===ordinal(number);
      let score=0;
      // With an explicit parent the subject survives in the heading, so a
      // long item can be clipped around the requested detail instead.
      let focus=governs && item.length>excerptLimit ? undefined : direct;
      const lower=item.toLowerCase();
      for (const {word,weight} of words) {
        const start=lower.indexOf(word);
        if (start<0) continue;
        score+=weight;
        focus??={start,end:start+word.length};
      }
      const hit={start:at+(focus?.start??0),end:at+(focus?.end??1),score};
      if (numbered) return hit;
      if (score && (!best || score>best.score)) best=hit;
    }
    if (governs && boundary<raw.length) break;
  }
  return best;
}

export function episode(row:Observation,term:string,query='',strictVersion=false):{excerpt:string;stage:string}|undefined {
  // Use the unabridged title for the evidence, not the recurring-meeting grouping key.
  let text=safeSourceText(row.text);
  if (!text || !term.trim() || term.length>80) return;
  // The number scrubber may absorb the last digit of a version next to a date.
  // Reuse the title sanitizer in that case, never reinsert unsanitized text.
  if (row.kind==='meeting' && /\d\. *…|… *\.\d/.test(text.split('\n',1)[0]!))
    text=safeSourceText(row.text,true);
  let hit=mentionSpan(text,term,strictVersion);
  if (!hit) return;
  const markers=Array.from(text.matchAll(marker),m=>m.index+Number(/^[\s。;!?:]/u.test(m[0])));
  const first=markers[0]??text.length;
  const title=headingOf(text.slice(0,first));
  const governs=hit.start<first && first<text.length && (minutes.test(title) || labelLine.test(title.trim())) && !!mentionSpan(title,term,strictVersion);
  const selected=query && (governs || hit.start>=first) && markers.length
    ? matchingItem(text,markers,term,query,governs,strictVersion):undefined;
  if (selected) hit=selected;
  else if (governs) {
    // Prefer an explicit item. If the title is the only mention, the first item
    // carries the substance, including any follow-up sentences within that item.
    const list=text.slice(first);
    const detail=mentionSpan(list.slice(0,sectionEnd(list)),term,strictVersion);
    hit={start:first+(detail?.start??0),end:first+(detail?.end??1)};
  }

  let a=0,b=first,lead='',tail='';
  if (hit.start>=first) {
    const at=hit.start;
    const next=markers.findIndex(n=>n>at);
    a=markers[next===-1?markers.length-1:next-1]!;
    b=markers[next]??text.length;
  }
  const itemStart=a,itemEnd=b;
  const item=text.slice(a,b);
  // A new attributed clause can begin after a comma, even inside one
  // numbered item. Leave conditions and introductory phrases attached.
  const sentences=cutsOf(item).map(n=>n+itemStart);
  for (const comma of item.matchAll(/,/gu)) {
    const at=itemStart+comma.index;
    const left=text.slice(Math.max(itemStart,at-60),at).split(/[,。;!?\n]/u).at(-1)!;
    if (differentActor(left,text.slice(at+1,at+61))) sentences.push(at+1);
  }
  const cuts=[itemStart,...new Set([...sentences,itemEnd].sort((x,y)=>x-y))];
  const i=cuts.findIndex(c=>c>hit.start)-1;
  a=cuts[i]!;
  b=cuts[i+1]!;
  const focus=text.slice(a,b).trim();
  // Adjacent sentences can repeat the same name for an independent version.
  const differentVersion=(part:string)=>strictVersion && exactMentionSpan(part,term) && !mentionSpan(part,term,true);
  if (hit.start<first) {
    // Only look one sentence back. A paragraph break or a redaction terminates
    // context even when a repeated noun would otherwise link both sides.
    if (a>0) {
      const previous=text.slice(cuts[i-1],a);
      if (!differentVersion(previous) && related(previous.trim(),focus)) lead=previous;
    }
    // A separate goal, qualifier or rescheduling notice often follows the topic.
    for (const cut of cuts.slice(i+2)) {
      const next=text.slice(b,cut);
      if (!next.trim() || masked.test(next) || differentVersion(next) || differentActor(focus,next)) break;
      if (!continuation.test(next.trim())) {
        if (related(focus,next.trim()) || labelLine.test(focus) && !labelLine.test(next.trim())) tail=next;
        break;
      }
      b=cut;
    }
  } else {
    // Keep the complete list item unless a new heading, paragraph or
    // separately attributed action starts a different subject.
    for (let j=i-1;j>=0;j--) {
      const previous=text.slice(cuts[j],a);
      if (!previous.trim() || masked.test(previous) || differentVersion(previous) || differentActor(previous,focus)) break;
      a=cuts[j]!;
      if (labelLine.test(previous.trim().replace(itemNumber,''))) break;
    }
    for (let j=i+2;j<cuts.length;j++) {
      const next=text.slice(b,cuts[j]);
      if (!next.trim() || masked.test(next) || differentVersion(next) || labelLine.test(next.trim()) || differentActor(focus,next)) break;
      b=cuts[j]!;
    }
  }
  let heading=selected && governs ? title : headingOf(text.slice(0,hit.start<first?a:itemStart));
  const block=text.slice(a,b).trimEnd().replace(/,$/,'');
  if (heading && (differentVersion(heading) || block.trimStart().startsWith(heading))) heading='';
  const clipped=b===text.length&&row.text.length>12000;
  const limit=excerptLimit-heading.length-Number(clipped);
  const body=bounded(block,hit.start-a,hit.end-a,limit);
  // Neighbouring text explains the hit, but it cannot promote it to a decision,
  // cancel it, or displace the matched sentence under the evidence budget.
  if (heading.trim().endsWith(lead.trim()) || lead.length+body.length>limit) lead='';
  if (lead.length+body.length+tail.length>limit) tail='';
  const excerpt=(heading+lead+body+tail+(clipped?'…':'')).trim();
  return {excerpt,stage:classify(row.kind,heading,body.trim())};
}
