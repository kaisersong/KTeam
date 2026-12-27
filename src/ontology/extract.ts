import type {Observation, Signal} from './types.js';

const privateField = /密码|口令|验证码|密钥|私钥|身份证|银行卡|api[ _-]?key|bearer\s|private key|authorization|access[ _-]?token|(?:passwd|password|token|secret|cookie)["']?\s*[:=]|sk-[\w-]{16,}|AKIA\w{16}|eyJ[\w-]+\.[\w-]+\.[\w-]+/i;
const generic = /^(?:会议|周会|例会|周例会|日程|工作会议|线上会议|讨论|通知|提醒|公告|邀请|会议邀请|会议通知|会议纪要|议程|主题|议题|注意|重要|紧急|转发|链接|文件|图片|视频|表情|消息|附件|负责人|口径|指标|规则|定义|方案|结论|决议|决定|我们|大家|今天|明天|本周|下周|如下|这个|那个|收到|好的)$/;
const uncertain = /[?？]|是否|建议|考虑|要不|能否|拟定|尚未|没有|暂未|暂定|待定|假设|如果|待拍板|待确认|不(?:再|会|能)?(?:决定|负责|承诺|采用|同意)/;
const metric = /(?:率|额|数|量|比|成本|收入|均值|单价|时长|占比|指标|GMV|ARR|DAU|MAU)$/i;
const rule = /(?:制度|规范|政策|规则|约定|办法|标准|要求)$/;
const quoted = /《[^《》]{2,80}》|【[^【】]{2,80}】|「[^「」]{2,80}」|“[^“”]{2,80}”|#[^#]{2,40}#/gu;
const decision = /(?:^|[, :]|会议|我们|团队|最终|一致|已经|已)(?:决定|决议|拍板|确定采用|敲定)/;
const commitment = /(?:^|[, :])我(?:们)?(?:(?:来|将|会|(?:今天|明天|后天|下周[一二三四五六日]?|本周[一二三四五六日]?)(?:上午|下午|晚上)?前?|尽快|马上)(?:尽快)?(?:整理|跟进|处理|对接|反馈|安排|核实|修复|补充|协调|发布|完成|推进|更新|组织|检查)|(?:来|将|会)?(?:负责|承诺|提交|交付))(?!了|过|的|完)/;
const namedWork = /^(?:[: ]|采用|通过|启动|推进|提交|交付|整理|跟进|推迟|取消)*([\p{L}\p{N}_-]{2,20}(?:方案|计划|项目|清单|文档|报告|规范|流程|合同|测试|联调|验收|上线|评审|材料|需求|问题|功能|版本|策略|接口|标准|事项))(?:[, ]|$)/u;

function scrub(value: string) {
  return value.replace(/<[^>]{1,300}>|[a-z][\w+.-]{0,14}:\/\/\S+|[\w.+-]{0,80}@[\p{L}\p{N}._-]+|(?:\+?\d[ ()-]?){7,}|[\w-]{24,}/giu,'…')
    .replace(/[\s\p{Cc}]+/gu,' ').trim();
}

function meetingTitle(line:string) {
  // Only strip dates or sequence numbers at the edges. Product names may include years.
  const date = /(?:20\d\d[-年/.]\d{1,2}[-月/.]\d{1,2}日?|20\d{6}|\d{1,2}月\d{1,2}日)(?!\d)/g;
  return line.replace(/^(?:【会议邀请】|会议主题:|会议名称:|主题:)\s*/,'')
    .replace(/\s*\(?第[一二三四五六七八九十\d]+[次期周]\)?$/,'')
    .replace(date,(value,offset,source)=>offset===0 || offset+value.length===source.length ? '' : value).replace(/^[-—_| ]+|[-—_| ]+$/g,'');
}

function topic(value:string) {
  const term = value.trim().replace(/^[《【「“"](.+)[》】」”"]$/u,'$1').trim();
  if (term.length < 2 || term.length > 80 || !/\p{L}/u.test(term) || generic.test(term) ||
      /…|[?!<>{}]|^[我你他它](?:们|是|的|会)|^请(?:问|你|大家)/.test(term)) return;
  return term;
}

export function safeSourceText(value:string,meeting=false) {
  const text = value.slice(0,12000).normalize('NFKC').replace(/\p{Cf}/gu,'').trim();
  if (!text || privateField.test(text)) return '';
  return text.split(/\r?\n/).map((line,i)=>scrub(meeting && i===0 ? meetingTitle(line) : line)).join('\n');
}

/** Extract bounded evidence only. A speech act is a lead for review and conveys no authority. */
export function extractEvidence(record: Observation): Signal[] {
  const text = safeSourceText(record.text,record.kind==='meeting');
  if (!text) return [];
  const found = new Map<string, Signal>();
  function offer(value:string, kind:Signal['kind'], relation:Signal['relation'], excerpt:string, confidence:number) {
    const term = topic(value);
    if (!term || !excerpt.includes(term)) return;
    const key = term.toLowerCase();
    if ((found.get(key)?.confidence ?? 0) < confidence) found.set(key,{term,kind,relation,excerpt,confidence});
  }

  const lines = text.split(/\r?\n/);
  if (record.kind==='meeting') {
    const title = lines[0]!;
    offer(title,'Concept','discusses',title,0.76);
  }
  for (const line of lines) {
    const tentative = uncertain.test(line);
    for (const phrase of line.split(/[。;!?]+/u)) {
      const sentence = phrase.trim().slice(0,180).replace(/[\uD800-\uDBFF]$/,'');
      if (!sentence) continue;
      const definition = sentence.match(/^(?:(?:定义|指标|口径|规则|概念|术语):\s*)?([《【「“"]?[\p{L}\p{N} ._+-]{2,36}?[》】」”"]?)(?:的)?\s*(口径(?:为|是|改为|:)?|定义(?:为|是|:)|是指|指的是|计算公式[:为]|=|必须|不得|禁止)\s*(.{2,})$/u);
      if (definition && !tentative) {
        const [,name,verb] = definition;
        const term = topic(name!);
        if (term) {
          const kind = /必须|禁止|不得/.test(verb!) || rule.test(term) || sentence.startsWith('规则:') ? 'Rule' :
            /口径|计算公式|=/.test(verb!) || metric.test(term) || /^(指标|口径):/.test(sentence) ? 'Metric' : 'Concept';
          offer(term,kind,'defines',sentence,0.9);
        }
      }

      // Require an explicit subject and a named topic. A standalone “我来跟进一下”
      // does not identify which matter is being discussed.
      const action = tentative || /(?:由|请).{0,12}(?:决定|拍板|负责)|请问|希望我|建议我/.test(sentence)
        ? null : decision.exec(sentence) ?? commitment.exec(sentence);
      const hint = action && (decision.test(action[0]) ? 'decision_hint' : 'commitment_hint');
      if (action && hint) {
        const work = namedWork.exec(sentence.slice(action.index + action[0].length))?.[1];
        if (work) offer(work,rule.test(work) ? 'Rule' : 'Concept',hint,sentence,0.69);
      }
      for (const match of sentence.matchAll(quoted)) {
        const name = match[0].slice(1,-1).trim();
        const kind = rule.test(name) ? 'Rule' : metric.test(name) ? 'Metric' : match[0].startsWith('《') ? 'Page' : 'Concept';
        offer(name,kind,hint ?? 'mentions',sentence,hint ? 0.72 : 0.58);
      }
      if (record.kind==='document' && /^#{1,4} /.test(sentence)) offer(sentence.replace(/^#+ /,''),'Page','mentions',sentence,0.65);
    }
  }
  return [...found.values()].sort((a,b)=>b.confidence-a.confidence).slice(0,3);
}
