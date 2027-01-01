import {taskOwner} from '../../../src/protocol/aimp-task-access.js';
import {isSessionAgentSource} from '../../../src/session-agent-sources.js';
import type {NetworkView} from '../../../src/protocol/aimp-network.js';
import {messageAnchors} from '../../../src/protocol/message-reference.js';
import type {Vocabulary} from './aimp-prompt.js';

function take(value:string,words:string[]){
 const phrase=words.filter(w=>value.startsWith(w)).sort((a,b)=>b.length-a.length)[0];
 return phrase?value.slice(phrase.length).trimStart():undefined;
}
const punctuation=(s:string)=>s.replace(/^[，,:：][ \t]*/u,'');
const key=(s:string)=>s.replace(/[ \t]+/g,'').replace(/^灵基/u,'lingee').toLowerCase();

// A hold anywhere in the composer overrides an apparent request, even
// when the user appends it after a question mark or without punctuation.
function hold(body:string){
 const compact=body.replace(/\s+/gu,'');
 return /(?:暂缓|暂且不|先等等|先等一下|稍后再|先放一放|暂时别|草拟|拟稿|起草|草稿|只拟|拟个稿|等我回复|确认后再)/u.test(compact)||
  /^(?:[“「『"]|原文[：:]|引用[：:]|>)/u.test(compact)||
  /(?:别|不要|不用|不许|不必|禁止|无需|不需要|先不|暂不|暂时不|不想|不能|不准)(?:真的?|直接|实际|对外|现在|着急|急着|去|再){0,3}(?:发|转发|传给|联系|提交|提问|委托|问|找|通知|派单|执行)/u.test(compact)||
  /(?:只在本地|仅在本地|仅供预览|只问小K|(?:先|仅|只)(?:是|用|需要|需)?(?:帮我)?(?:写|拟|打|做|起草)?(?:个|一份|一个)?(?:草稿|草案|预览)|(?:等|经|待)我(?:先)?(?:确认|同意|批准|看过|过目)|先给我(?:看|确认|过目)|确认后再发)/iu.test(compact)||
  /(?:^|[，,。；;！!？?、.])(?:先别|别|不要|不用|取消|不必|无需|不想|暂时不|先不|暂不)/u.test(compact);
}

// Only parse the start of an explicit instruction in the user's own composer.
// The Skill contains literal vocabulary only. Resolve names from the directory,
// never from a quoted message, profile description or generated response.
export function singleRequest(value:string,words:Vocabulary){
 if(!words.ask?.length||!words.delegateActions?.length||value.length>4000||
     /[\r\n\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069@＠]/u.test(value)||messageAnchors(value).length)return;
 let rest=value.trim();
 const addressed=take(rest,words.names.flatMap(name=>[name,name.toLowerCase()]));
 if(addressed!==undefined)rest=punctuation(addressed);
 const polite=take(rest,words.polite);
 rest=polite??rest;
 const help=take(rest,words.assist);
 rest=help??rest;
 const question=take(rest,words.ask);
 const assign=take(rest,words.assign);
 if(question===undefined&&assign===undefined&&polite===undefined)return;
 rest=question??assign??rest;
 const match=/^(?:灵基[ \t]*)?[a-z0-9][a-z0-9._-]*(?:[ \t]+[a-z0-9][a-z0-9._-]*)*/i.exec(rest);
 if(!match||match[0].length>96)return;
 const label=match[0],agent=key(label);
 const clause=rest.slice(label.length).trimStart(),body=punctuation(clause).trim();
 if(body.length<2||/^[、，,:：;；。？！?!]/u.test(body)||
    /^(?:和|及|跟|与|还有|以及|或|再让|一起|共同|分别|同时|[+&])/u.test(body)||
    hold(body)||
    /(?:顺便|然后|并且|再|同时)\s*(?:让|请|问|联系|找)\s*(?:灵基|[a-z0-9])/iu.test(body))return;
 // A question can follow an agent name directly in ordinary speech. Keep
 // questions about the name or product local, even when an ask verb appears.
 const asking=question!==undefined;
 if(asking&&/^(?:的|是(?:什么|谁|哪|啥|怎么|不是)|什么意思|怎么样[？?。!！]*$|怎么(?:用|读|拼|念|写)[？?。!！]*$)/u.test(body))return;
 const inquiry=asking&&(/^[:：,，]/u.test(clause)||words.delegateQuestions?.some(w=>body.includes(w)));
 if(!inquiry&&take(body,words.delegateActions)===undefined)return;
 return {label,agent,body};
}

export type LocalTarget={
 id:string;name:string;runtimeSource?:string;status?:string;directoryMember?:boolean;isAssistant?:boolean;
 binding?:unknown;connection?:{id:string;botId:string;name:string;driver:string;status:string;receiving:boolean;revision:number}|null;
};

// Only a verified external-session driver for this exact app can yield to
// the owner's AIMP route. An offline local bot alone is not sufficient.
function dormantSession(bot:LocalTarget,agent:string){
 const c=bot.connection;
 if(bot.runtimeSource!=='kteam-external-agent'||bot.directoryMember!==true||bot.isAssistant!==false||
    bot.status!=='offline'||bot.binding!==null||!bot.id||!c||c.status!=='connected'||c.receiving!==false||
    c.botId!==bot.id||c.name!==bot.name||!c.id||!Number.isSafeInteger(c.revision)||
    c.driver!==agent||c.driver==='other'||!isSessionAgentSource(c.driver))return;
 return {bot:bot.id,link:c.id,revision:c.revision};
}

type SingleRoute={to:string;owner:string;revision:string;body:string;dormant?:ReturnType<typeof dormantSession>;blocked?:never}
 |{blocked:string;to?:never;dormant?:never};
export function resolveSingle(request:NonNullable<ReturnType<typeof singleRequest>>,network:NetworkView|undefined,local:LocalTarget[]):SingleRoute|undefined{
 if(network?.status!=='connected'||!network.directory)return;
 const {agent}=request;
 const matches=network.directory.contacts.flatMap(c=>c.agents).filter(a=>a.split('@')[0]===agent);
 const to=matches[0];
 if(!to)return;
 const same=local.filter(bot=>key(bot.name)===agent);
 const dormant=same.length===1?dormantSession(same[0]!,agent):undefined;
 if(matches.length!==1||(same.length>0&&!dormant))
  return {blocked:'有多个同名联系人，请用完整地址选择收件人。'} as const;
 const owner=taskOwner(network.directory.contacts,network.address,to);
 const rules=network.rules?.filter(r=>r.address===to);
 const rule=rules?.[0];
 if(network.issue||!owner||!network.autoReply?.includes(to)||!rule?.ownerBound||rule.blocked||rule.keyword||rules?.length!==1)
  return {blocked:'请先核对本人关联、双向 L3 和自动处理规则。'} as const;
 return {to,owner,revision:network.revision,body:request.body,...(dormant?{dormant}:{})} as const;
}
