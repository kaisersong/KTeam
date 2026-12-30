import {taskOwner} from '../../../src/protocol/aimp-task-access.js';
import type {NetworkView} from '../../../src/protocol/aimp-network.js';
import {messageAnchors} from '../../../src/protocol/message-reference.js';
import type {Vocabulary} from './aimp-prompt.js';

function take(value:string,words:string[]){
 const phrase=words.filter(w=>value.startsWith(w)).sort((a,b)=>b.length-a.length)[0];
 return phrase?value.slice(phrase.length).trimStart():undefined;
}
const punctuation=(s:string)=>s.replace(/^[，,:：][ \t]*/u,'');
const key=(s:string)=>s.replace(/[ \t]+/g,'').replace(/^灵基/u,'lingee').toLowerCase();

// Only parse the start of an explicit instruction in the user's own composer.
// The Skill contains literal vocabulary only. Resolve names from the directory,
// never from a quoted message, profile description or generated response.
export function singleRequest(value:string,words:Vocabulary){
 if(!words.ask?.length||!words.delegateActions?.length||value.length>4000||
     /[\r\n\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069@＠]/u.test(value)||messageAnchors(value).length)return;
 let rest=value.trim();
 const addressed=take(rest,words.names);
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
    /(?:别|不要|不用|不许|不必|禁止|无需)(?:真的|直接|实际|对外)?(?:发送|转发|发给|联系|提问|委托|问他|问她|问对方)|只在本地/u.test(body)||
    /(?:^|[，,。；;！!])\s*(?:先别|别|不要|不用|取消|不必|无需|不想|只问小K|暂时不|不要发|仅在本地)/u.test(body)||
    /(?:顺便|然后|并且|再|同时)\s*(?:让|请|问|联系|找)\s*(?:灵基|[a-z0-9])/iu.test(body))return;
 // A bare question about an agent ("问问 Muse 是什么") is not a handoff.
 if((question===undefined||!/^[:：,，]/u.test(clause))&&take(body,words.delegateActions)===undefined)return;
 return {label,agent,body};
}

export function resolveSingle(request:NonNullable<ReturnType<typeof singleRequest>>,network:NetworkView|undefined,local:string[]){
 if(network?.status!=='connected'||!network.directory)return;
 const {agent}=request;
 const matches=network.directory.contacts.flatMap(c=>c.agents).filter(a=>a.split('@')[0]===agent);
 const to=matches[0];
 if(!to)return;
 if(matches.length!==1||local.some(s=>key(s)===agent))
  return {blocked:'有多个同名联系人，请用完整地址选择收件人。'} as const;
 const owner=taskOwner(network.directory.contacts,network.address,to);
 const rules=network.rules?.filter(r=>r.address===to);
 const rule=rules?.[0];
 if(network.issue||!owner||!network.autoReply?.includes(to)||!rule?.ownerBound||rule.blocked||rule.keyword||rules?.length!==1)
  return {blocked:'请先核对本人关联、双向 L3 和自动处理规则。'} as const;
 return {to,owner,revision:network.revision,body:request.body} as const;
}
