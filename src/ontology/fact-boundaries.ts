// These are cues for reading a passage, not new facts about the sender.
// Never infer an owner's identity or invert the polarity of a question.
const challenge=/难道|凭什么|谁说|何以|何曾|岂(?:能|不)|怎能|怎么能|质疑|反问|不认同|不赞成|不等于|(?:就是|等于|意味|代表|证明|算|=)[^。!?\n]{0,80}\?/;
const ordered=/(?:首先|先行|先(?!生|进|前|例|知|天)|其次|然后|(?<!不)再(?!次|见|生|现)|接着|随后|最后|之后|顺序|先后|第[一二三四五六七八九十\d]+步)/;
const scope=/(?:^|[\n;。])\s*(?:【[^】\n]{1,36}】|《[^》\n]{1,36}》|[^。;!?:\n]{1,32}(?:计划|规划|项目|方案|团队|部门|公司|中心|[一二三四1-4]季度|Q[1-4]|[上下]半年)\s*[:\s])/iu;

export function factBoundaries(question:string,passages:readonly string[]) {
  const texts=passages.map(s=>s.normalize('NFKC'));
  const cues:string[]=[];
  if (ordered.test(question.normalize('NFKC')) || texts.some(t=>ordered.test(t) && /[,;、。\n]/.test(t)))
    cues.push('只写明示的先后，并列、范围和方式不排成步骤');
  if (texts.some(t=>scope.test(t)))
    cues.push('照录标题明示的范围，只涵盖所列事项，不推断责任或其他行动');
  if (texts.some(t=>challenge.test(t) || /[?]/.test(t) && /为何|为什么|吗|呢|是否/.test(t)))
    cues.push('分句照录主张、被质疑的说法和理由，问句不表示认同，相邻陈述也不能改成疑问');
  return cues.join('。');
}
