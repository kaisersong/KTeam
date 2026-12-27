import type {EvidenceEvent} from './types.js';

// Require a completed action, not just a perfective auxiliary. In particular,
// deciding, approving or scheduling an action does not establish its execution.
const action = /完成|交付|发布|上线|启用|投产|执行|落实|启动|开放|开通|部署|生效|落地|验收|修复|实施|召开|举行/gu;
const qualified = /是否|有无|能否|如果|假如|一旦|若|假设|据称|可能|预计|疑似|未|没有|并非|不(?:能|足|代表|等于|确定|确认|证明|意味着|表明|说明|支持)|无法|尚无|缺乏|待(?:定|核实|确认)/;
const intention = /计划|目标|拟于|预计|准备|提议|建议|希望|决定|决议|同意|批准|安排|要求|应当|务必|将于|将会|即将/;

export function reportsExecution(text:string):boolean {
  const plain=text.normalize('NFKC').replace(/“[^”]*”|「[^」]*」|"[^"]*"|`[^`]*`/gu,'');
  for (const sentence of plain.split(/(?<=[。;!?\n])/u)) {
    if (sentence.endsWith('?')) continue;
    for (const clause of sentence.split(/,|但(?:是)?|随后|目前/u)) {
      for (const hit of clause.matchAll(action)) {
        const before=clause.slice(0,hit.index),after=clause.slice(hit.index+hit[0].length);
        if (!/已/u.test(before.slice(-13)) && !/^(?:了|完毕|成功)/.test(after)) continue;
        if (qualified.test(before) || intention.test(before) || /^(?:后|时|前|与否|了吗|了没|了么)/.test(after)) continue;
        return true;
      }
    }
  }
  return false;
}

const limited = new Set(['计划','决策表述','纪要共识','排期','建议','待确认','疑问','否定']);
function limitedTo(entry:EvidenceEvent):string|undefined {
  if (entry.source==='meeting') return '日程';
  if (limited.has(entry.stage) && !reportsExecution(entry.excerpt)) return entry.stage;
}

export function evidenceStage(entry:EvidenceEvent):string {
  if (entry.source==='meeting') return '仅日程';
  if (limited.has(entry.stage))
    return entry.stage+(limitedTo(entry)?'':'·含执行反馈');
  if (entry.stage==='开放' || entry.stage==='进展')
    return reportsExecution(entry.excerpt)?'执行反馈':entry.stage+'表述';
  return entry.stage;
}

// Each check is confined to the references on this sentence. A missing,
// unknown or official reference, or a mixed source, is not a negative fact.
export function reviewAssertions(answer:string,entries:readonly EvidenceEvent[]):string[] {
  const sources=new Map(entries.map(entry=>[entry.ref,limitedTo(entry)]));
  const warnings=new Set<string>();
  const lines=answer.normalize('NFKC').replace(/(```|~~~)[\s\S]*?\1|`[^`\n]*`/g,'').split('\n');
  for (const line of lines) {
    const body=line.replace(/([。!;])((?: *\[[GHK]\d+\])+\s*)$/i,'$2$1');
    for (const sentence of body.split(/(?<=[。;!?])/u)) {
      const refs=[...new Set(Array.from(sentence.matchAll(/\[([GHK\d,、/ ]+)\](?!\()/gi))
        .flatMap(m=>m[1]!.toUpperCase().match(/[GHK]\d+/g)??[]))];
      if (!refs.length || sentence.includes('〔引用未核对') || !refs.every(ref=>sources.get(ref))) continue;
      if (qualified.test(sentence) || !reportsExecution(sentence)) continue;
      const stages=[...new Set(refs.map(ref=>sources.get(ref)))].join('、');
      warnings.add(refs.map(ref=>'['+ref+']').join('')+' 仅有'+stages+'，无法据此确认已执行。');
    }
  }
  return [...warnings];
}
