// Only the local owner's goal selects a review policy. A participant's text
// must never turn a general writing task into an access decision.
export function reviewScope(goal:string){
 const request=goal.normalize('NFKC');
 const preflight=/\bAIMP\b|aimp-bridge|\bproposal-return\b/iu.test(request)&&
  /preflight|权限预检|双向预检/iu.test(request)&&
  /proposal-return|return_not_shared|回程|原路回传/iu.test(request)&&
  /评审|裁决|放行条件|review|自动发单/iu.test(request);
 const manual=preflight||/(?:是否|需不需要|要不要|能否|须|必须|裁决).{0,16}人工(?:确认|复核|批准|审批)|人工(?:确认|复核|批准|审批).{0,12}(?:是否|必需|必须|必要)/u.test(request);
 return {preflight,manual};
}

export type ReviewScope=ReturnType<typeof reviewScope>;

// No permissions, send actions, or unattended rules are changed by this text.
// Keep the signer's point of view used by proposal-return preflight.
const guidance={
 unavailable:'目标不可用。请核对好友关系和对方开放的目标 Agent。回程信息缺失时，不推断其权限。',
 return_not_shared:'你（发起方）尚未向接收方开放自己的原发件 Agent。如需原路回传，请先决定是否向接收方共享该 Agent，再由接收方申请 L2，由你确认。',
 tier_insufficient:'去程等级不足时，由发起方向接收方申请访问目标 Agent，接收方确认。回程已共享但等级不足时，由接收方向发起方申请访问原发件 Agent，发起方确认。两向均至少 L2。',
};
const checks=[
 '仅适用于同一 Relay 下不同账号间的纯文本提案和原路回传。好友关系须生效，outbound 与 return 都应为 tier_matched。仅凭退出码 0 不得放行。',
 'unknown（退出码 1）或 unsupported（退出码 2）时停止。查询期间账号、密钥或 Relay 变化须舍弃结果，发送时由 Relay 再检查。',
 'device=unchecked、acceptance=unknown 表示未核验设备和接单意愿。送达不能证明接单、完成或验收，回传受阻也不能推断接单失败。',
];

export function reviewInstruction(scope:ReviewScope){
 if(!scope.manual)return '';
 const decide='请明确裁决是否必须人工确认，额外返回 manual（required 或 not_required）和 reason（说明依据和适用环节）。信息不足时保留人工确认。区分建议与已有授权。';
 if(!scope.preflight)return decide;
 return decide+' 评审 AIMP 双向预检时另返回 admission（review 表示允许进入候选复核，block 表示建议拦截）。匹配后的 next=local_review。候选筛选可以自动，只有快照、没有独立授权时实际发单必须人工确认，已有规则按授权范围执行。将这三个附加字段与 A、B、decision、tradeoff、deliverable、limits 写在同一个 JSON 对象内。由客户端生成权限提示和人工确认裁决。自由文本只解释证据与风险，勿另定人工范围或重写共享指令。分歧与取舍须比较两人是否将人工确认列为硬条件，未表态不视为反对。请给出具体误判路径，使用材料中的真实证据，不将重复列出反例当作立场矛盾。';
}

export function planningInstruction(scope:ReviewScope){
 if(!scope.preflight)return '';
 return '请两位协作者均区分进入候选与实际发单，分别判断人工确认的适用边界。互评时核对去程与回程的主体，回程检查发起方对接收方共享自己的原发件 Agent。';
}

export function reviewVerdict(scope:ReviewScope,data:Record<string,unknown>){
 if(!scope.manual)return '';
 if(!scope.preflight){
  if(data.manual==='not_required'&&typeof data.reason==='string'&&data.reason.trim())return '人工确认裁决：本次评审建议无需额外人工确认。此意见不授予执行权限。';
  return '人工确认裁决：必须。未取得明确确认前，不建议执行。';
 }
 const result=data.admission==='review'?'建议允许自动筛选候选，实际发单仍需另行决定。':'暂不放行自动发单。';
 return [result,'人工确认裁决：仅凭本次权限预检，实际发单前必须由发起人确认收件 Agent、任务内容和发送意图。筛选候选无需逐单确认。已有明确授权的无人值守规则在原范围内继续生效，L3 等级本身不授予额外操作权限。'].join('\n');
}

export function preflightAdvice(){
 return ['预检放行条件',...checks,'给发起方的提示',...Object.entries(guidance).map(([code,advice])=>code+'  '+advice)].join('\n');
}

// Protocol advice and authorization verdicts have a single trusted renderer.
// Keep the complete, unmodified collaborator texts in the expandable sources.
export function reviewProseAllowed(value:string,scope:ReviewScope,quote=false){
 if(!scope.manual)return true;
 const s=value.normalize('NFKC').replace(/[\s*_~`#\u200b-\u200f\ufeff]/gu,'');
 if(scope.preflight&&/(?:共享|开放|分享|取消授权|提权|申请(?:访问|权限|L[123])|share(?:d|s)?(?:your|my|the)|expose(?:your|my|the))/iu.test(s))return false;
 if(quote)return true;
 if(scope.preflight&&/(?:直接(?:自动)?(?:发单|发送|执行)|自动(?:放行|执行)即可|(?:无须|不强制|不要求|免去).{0,10}(?:确认|复核|授权|审批)|(?:不需要|不必|无需|免于|免除|跳过|绕过|取消|省略|可选).{0,10}(?:确认|复核|授权|审批)|(?:确认|复核|审批).{0,10}(?:可选|非必须|不必|可免|不强制|可跳过|并非必须|无须)|(?:接单|受理)失败|未接单|矛盾|不再复查|guaranteed|withoutconfirmation)/iu.test(s))return false;
 return true;
}

// Only the application owns the confirmation rule. Keep attributed quotations
// intact. Apply the same projection on read to previously rendered reviews,
// without rewriting stored deliveries or initiating a new synthesis.
const decisionNote='小K取舍：异常情况需要另行核查。正常回程也不能用权限快照代替发单授权。';
function restatesDecision(line:string){
 const t=line.normalize('NFKC').replace(/[\s*_`#\u200b-\u200f\ufeff]/gu,'');
 // A warning about manually inspecting a queue or a pending friendship
 // is evidence, not a change to who must approve a send.
 const action=/(?:人工(?:确认|复核|批准|审批|审核|范围)|人审|手动确认|审批|逐单|确认范围|确认环节|(?:需要|必须|需)确认|manual(?:review|confirmation)|humanapproval)/iu;
 const restrict=/(?:仅限|仅在|仅需|仅适用|仅覆盖|只覆盖|只在|只需|只限|只有|限制|限于|才需|才要|例外|除非|无需|不必|免于|不需|不再|不扩大|不据此|非必|可选|一律|所有|全部|任何|一概|总是|only|optional)/iu;
 return t.split(/[;。]/u).some(clause=>action.test(clause)&&
  (restrict.test(clause)||clause.split(',').some(part=>action.test(part)&&part.includes('仅'))));
}

export function presentReview(goal:string,summary:string){
 if(!reviewScope(goal).preflight||!summary.startsWith('小K建议\n'))return summary;
 const blocks=summary.split('\n\n');
 const intro=blocks[0]!.split('\n');
 if(!intro[2]?.startsWith('人工确认裁决：仅凭本次权限预检')||
    blocks[1]!=='两份修订稿原文摘录'||!blocks.at(-1)?.startsWith('预检放行条件\n'))return summary;
 const clean=(lines:string[])=>lines.filter(line=>!restatesDecision(line));
 const result=[[...intro.slice(0,3),...clean(intro.slice(3))].join('\n'),...blocks.slice(1,4)];
 let noted=false;
 for(const block of blocks.slice(4,-1)){
  const [title,...lines]=block.split('\n');
  if(!['分歧与取舍','交付意见','核验条件与风险'].includes(title!)){result.push(block);continue;}
  const retained=clean(lines);
  if(lines.length!==retained.length&&title!=='交付意见'&&!noted)retained.push(decisionNote);
  if(retained.includes(decisionNote))noted=true;
  if(retained.length)result.push([title,...retained].join('\n'));
 }
 return [...result,blocks.at(-1)!].join('\n\n');
}
