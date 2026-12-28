import {canSelect,type Collaborator} from './aimp-collab-model.js';

export type JointPrompt={goal:string;recipients?:[string,string]};

// Only the request at the start of the draft may identify recipients. In
// particular, never search pasted material or later lines for account names.
const command=/^(?:\/joint|(?:(?:(?:请你?|麻烦你?)[ \t]*)?(?:(?:帮我|替我)[ \t]*)?(?:发起|新建|创建|安排|开启)[ \t]*(?:一?个|一?项)?[ \t]*)?(?:AIMP[ \t]*)?联合任务)(?=$|[\s:：,，@＠])/iu;
const request=/^(?:(?:请你?|麻烦你?)[ \t]*)?(?:(?:帮我|替我)[ \t]*)?(?:让|叫|安排|邀请|找)?[ \t]*/u;
const pair=/^([@＠]?[a-z0-9][a-z0-9._@-]{0,137})([ \t]*(?:和|与|跟|及|、|,|，|&)[ \t]*|[ \t]+)([@＠]?[a-z0-9][a-z0-9._@-]{0,137})(?![a-z0-9._@-])/iu;
const together=/^(?:一起|联合|协作|合作|共同|协同|配合)(?:来)?/u;
const strip=(s:string)=>s.replace(/^[\s，,:：]+/u,'');
const name=(s:string)=>s.replace(/^[@＠]/u,'').toLowerCase();
const invalid=/^(?:不要|不想|不用|不必|无需|别|取消|禁止|暂不|先别|先不|举例|示例|例子|比如|例如|如何|怎么|为什么|能否|可否|可以吗|是否|是什么|什么意思)/u;

export function jointPrompt(text:string):JointPrompt|undefined{
 const value=text.trim().replace(/^小[kＫ][ \t]*[，,:：]?[ \t]*/iu,'');
 const prefix=command.exec(value);
 const body=prefix?strip(value.slice(prefix[0].length)):value;
 const first=body.split(/\r?\n/u,1)[0]!.trim();
 if(invalid.test(first)||/(?:[?？]|[吗么呢][。！!]?)$/u.test(first))return;
 const lead=request.exec(body)![0];
 const rest=body.slice(lead.length);
 const match=pair.exec(rest);
 if(match){
  const a=match[1]!,sep=match[2]!.trim(),b=match[3]!;
  const marked=/^[@＠]/u.test(a)&&/^[@＠]/u.test(b);
  const tail=rest.slice(match[0].length).trimStart();
  const action=together.exec(tail);
  const explicit=prefix&&(marked||sep&&(lead||action||/^[和与跟及&]$/u.test(sep)));
  const directive=action&&(marked||lead&&sep);
  const extra=/^(?:的|之间|各自|[@＠、&]|以及|还有|加上|和|与|跟|及|等人?|[，,]\s*[@＠a-z0-9])/iu.test(tail);
  if(!extra&&(explicit||directive)){
   const goal=strip(tail.slice(action?.[0].length??0));
   if(invalid.test(goal))return;
   return {goal,recipients:[name(a),name(b)]};
  }
 }
 if(prefix)return {goal:body};
}

function resolve(token:string,candidates:Collaborator[]){
 const key=name(token);
 if(!key)return;
 const exact=candidates.filter(c=>c.address.toLowerCase()===key);
 if(exact.length)return exact.length===1?exact[0]:undefined;
 const handles=candidates.filter(c=>c.handle.toLowerCase()===key);
 if(handles.length)return handles.length===1?handles[0]:undefined;
 const aliases=candidates.filter(c=>c.handle.toLowerCase().split('-').includes(key));
 return aliases.length===1?aliases[0]:undefined;
}

export function promptPeers(prompt:JointPrompt,candidates:Collaborator[]):Collaborator[]{
 if(prompt.recipients?.length!==2)return [];
 const [first,second]=prompt.recipients.map(token=>resolve(token,candidates));
 return first&&second&&canSelect([first],second)?[first,second]:[];
}
