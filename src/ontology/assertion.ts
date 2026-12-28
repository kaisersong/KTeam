import type {EvidenceEvent} from './types.js';

const action = /完成|交付|发布|上线|启用|投产|执行|落实|启动|开放|开通|部署|生效|落地|验收|修复|实施|召开|举行/gu;
const decision = /决定|决议|敲定|拍板|批准|同意|达成(?:了)?共识/gu;
const question = /是否|有无|能否|可否|请问|谁说|哪里|哪有|何曾|何以|凭什么|难道|怎能|岂(?:能|不是|不)|怎么|何时|什么时候|有没有|是不是|了没|[吗么呢]\s*(?:$|[。!;?])/;
const qualified = /如果|假如|倘若|除非|一旦|若|假设|假定|据称|可能|预计|疑似|未(?!来)|没|并非|尚非|均非|非(?:已|实际|确实)|不(?:再|曾|是|能|会|足|代表|等于|确定|确认|证明|意味着|表明|说明|支持|清楚|知道|排除)|不\s*$|无法|尚无|无(?:从|证据|依据)|缺乏|待(?:定|核实|确认)/;
const intention = /计划|目标|拟(?:于|在|将|定)|预计|准备|打算|提议|建议|希望|决定|决议|共识|同意|批准|敲定|拍板|安排|排期|定于|原定|约定|筹备(?!会)|要求|应当|需要|务必|将于|将会|即将|(?:将|会)(?:正式|全面|对外|陆续|逐步)?$|有望|争取/;
const future = /明天|明日|明早|明晚|后天|明年|下(?:个)?(?:周|星期|月|季度)|未来|\d+天后/;
const past = /昨天|昨日|昨晚|前天|前日|上(?:个)?(?:周|星期|月|季度)|去年|\d+天前/;
const reservation = /^(?:仍然?|还|尚|暂|并|也)?(?:(?:有待|待|需)(?:确认|核实)|确认不了|未确认|未核实|无法确认|不能确认|不确定|不属实|存疑|尚无证据)/;
const quote = /“[^”]*”|「[^」]*」|‘[^’]*’|"[^"]*"|`[^`]*`/gu;
const citation = /\[([GHK]\d+(?:[ ,、/]+[GHK]\d+)*)\]/gi;

// Keep a trailing reservation with the claim it qualifies. An independent
// clause has its own polarity, tense and references.
function* clauses(sentence:string) {
  const parts=sentence.split(/,|但(?:是)?|不过|随后|然而/gu).map(s=>s.trim()).filter(Boolean);
  for (let i=0;i<parts.length;i++) {
    const clause=parts[i]!;
    if (reservation.test(parts[i+1]??'')) continue;
    yield clause;
  }
}

function asserts(clause:string,verb:RegExp):boolean {
  const text=clause.replace(citation,'').trim();
  if (text.includes('?') || question.test(text)) return false;
  for (const hit of text.matchAll(verb)) {
    const before=text.slice(0,hit.index),after=text.slice(hit.index+hit[0].length).trimStart();
    if (qualified.test(before) || intention.test(before) || future.test(before)) continue;
    if (/^(?:后|时|前|与否|了?[吗么没]|了?.{0,6}(?:计划|排期|安排|审批|申请|准备|决定|决议|通知))/.test(after)) continue;
    if (reservation.test(after)) continue;
    const recent=before.slice(-16);
    if (/已|实际|确实|的确/u.test(recent) || /^(?:了|完毕|成功)/.test(after) || past.test(recent)) return true;
  }
  return false;
}

export function reportsExecution(text:string):boolean {
  const plain=text.normalize('NFKC').replace(quote,'');
  for (const sentence of plain.split(/(?<=[。;!?\n])/u)) {
    for (const clause of clauses(sentence)) if (asserts(clause,action)) return true;
  }
  return false;
}

const scheduled = /已(?:经)?(?:安排|排期)|(?<!决)定于|排期在/;
const limited = new Set(['计划','决策表述','纪要共识','排期','建议','待确认','疑问','否定']);
function limitedTo(entry:EvidenceEvent,executed=reportsExecution(entry.excerpt)):string|undefined {
  if (entry.source==='meeting') return '日程';
  if (executed) return;
  if (limited.has(entry.stage)) return entry.stage;
  if (['进展','开放','讨论'].includes(entry.stage) && scheduled.test(entry.excerpt)) return '排期';
}

export function evidenceStage(entry:EvidenceEvent):string {
  if (entry.source==='meeting') return '仅日程';
  const executed=reportsExecution(entry.excerpt);
  const stage=limitedTo(entry,executed);
  if (stage) return stage;
  if (limited.has(entry.stage)) return entry.stage+'·含执行反馈';
  if (entry.stage==='开放' || entry.stage==='进展')
    return executed?'执行反馈':entry.stage+'表述';
  return entry.stage;
}

// Unknown, ambiguous and official references do not establish a mismatch.
export function reviewAssertions(answer:string,entries:readonly EvidenceEvent[]):string[] {
  const sources=new Map<string,string|undefined>();
  const intentOnly=new Set<string>();
  for (const entry of entries) {
    const valid=entry.ref.startsWith(entry.source==='meeting'?'H':'G') && !sources.has(entry.ref);
    const stage=valid?limitedTo(entry):undefined;
    sources.set(entry.ref,stage);
    if (stage==='日程' || ((stage==='计划'||stage==='排期') && !/决定|决议|共识|批准|同意|敲定|拍板|获批/.test(entry.excerpt)))
      intentOnly.add(entry.ref);
  }
  const warnings=new Map<string,string>();
  const lines=answer.normalize('NFKC')
    .replace(/(```|~~~)[\s\S]*?\1|\\.|!?\[[^\]\n]*\]\([^)]*\)|\bhttps?:\/\/[^\s。]+/gi,'')
    .replace(quote,'').split('\n');
  for (const line of lines) {
    // Keep lists of references together before splitting on Chinese commas.
    const body=line.replace(citation,m=>m.replaceAll(',',' '))
      .replace(/(\])\s*[,、]\s*(?=\[[GHK]\d)/gi,'$1 ')
      .replace(/([。!;])((?: *\[[GHK\d 、/]+\])+\s*)$/i,'$2$1');
    for (const sentence of body.split(/(?<=[。;!?])/u)) {
      for (const clause of clauses(sentence)) {
        const refs=[...new Set(Array.from(clause.matchAll(citation))
          .flatMap(m=>m[1]!.toUpperCase().match(/[GHK]\d+/g)??[]))];
        if (!refs.length || clause.includes('〔引用未核对') || !refs.every(ref=>sources.get(ref))) continue;
        const stages=[...new Set(refs.map(ref=>sources.get(ref)))];
        const claim=asserts(clause,action)?'已执行':
          refs.every(ref=>intentOnly.has(ref)) && asserts(clause,decision)?'已决定':'';
        if (!claim) continue;
        const key=claim+[...refs].sort().join(',');
        if (!warnings.has(key)) warnings.set(key,refs.map(ref=>'['+ref+']').join('')+' 仅有'+stages.join('、')+'，无法据此确认'+claim+'。');
      }
    }
  }
  return [...warnings.values()];
}
