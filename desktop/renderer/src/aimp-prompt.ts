import {canSelect,type Collaborator} from './aimp-collab-model.js';

export type JointPrompt={goal:string;recipients?:[string,string]};
const fields=['commands','names','labels','services','polite','assist','create','units','assign',
 'join','separators','actions','pairedActions','optional','ambiguous','exclude','question'] as const;
export type Vocabulary=Record<typeof fields[number],string[]>&Partial<Record<'ask'|'delegateActions'|'delegateQuestions'|'attachments'|'lan'|'tailscale'|'r2'|'verifyRoutes'|'privateTransfer'|'onlyRoute'|'forbidRoute'|'viaRoute',string[]>>;

export function attachmentHints(words:Vocabulary,goal:string,configured=false){
 const normalize=(s:string)=>s.toLowerCase().replace(/\s+/gu,'');
 const text=normalize(goal);
 const literals=(v:unknown):string[]=>Array.isArray(v)&&v.length<=64?
  v.filter((s):s is string=>typeof s==='string'&&!!s.trim()&&s.length<=48).map(normalize):[];
 const has=(v:unknown)=>literals(v).some(w=>text.includes(w));
 const all=['lan','tailscale','r2'] as const;
 const linked=(v:unknown,r:typeof all[number])=>literals(v).some(prefix=>literals(words[r]).some(name=>text.includes(prefix+name)));
 const blocked=(r:typeof all[number])=>linked(words.forbidRoute,r)||r==='r2'&&has(words.privateTransfer);
 const named=all.filter(r=>!blocked(r)&&has(words[r]));
 const only=named.filter(r=>linked(words.onlyRoute,r)||named.length===1&&linked(words.viaRoute,r));
 const verify=named.length>1&&has(words.verifyRoutes);
 const candidates=verify?named:only.length?only:all.filter(r=>!blocked(r));
 const needsCloud=!configured&&(verify||only.length>0)&&candidates.includes('r2');
 const routes=candidates.filter(r=>configured||r!=='r2');
 return {suggested:has(words.attachments)||verify,mode:verify?'verify' as const:'auto' as const,routes,needsCloud};
}

// The selected Skill supplies literal phrases, never script, regular expressions,
// recipients, permissions or shared text. Reject unknown schema versions.
export function vocabulary(input:unknown):Vocabulary|undefined{
 if(!input||typeof input!=='object'||!('version' in input)||input.version!==1)return;
 const data=input as unknown as Vocabulary;
 for(const key of ['ask','delegateActions','delegateQuestions'] as const){
  const terms=data[key];
  if(terms!==undefined&&(!Array.isArray(terms)||terms.length>64||terms.some(t=>typeof t!=='string'||!/^\p{Script=Han}{1,12}$/u.test(t))))return;
 }
 if(!fields.every(key=>Array.isArray(data[key])&&data[key].length<=64&&data[key].every(
  word=>typeof word==='string'&&word.length>0&&word.length<=48&&word.trim()===word&&!/[\r\n]/u.test(word))))return;
 return data;
}

const strip=(s:string)=>s.replace(/^[\s，,:：]+/u,'');
const space=(s:string)=>s.replace(/^[ \t]+/u,'');
const name=(s:string)=>s.replace(/^[@＠]/u,'').toLowerCase();
const handle=/^[@＠]?[a-z0-9][a-z0-9._@-]{0,137}(?![a-z0-9._@-])/iu;
function prefix(s:string,words:string[]){
 let match='';
 for(const w of words)if(w.length>match.length&&s.slice(0,w.length).toLowerCase()===w.toLowerCase())match=w;
 return match;
}
const skip=(s:string,words:string[])=>space(s.slice(prefix(s,words).length));
const atBoundary=(s:string)=>!s||/^[\s:：,，@＠]/u.test(s);

// Only an explicit instruction on the first line may select collaborators.
// Preserve the user's remaining goal verbatim, including multiline material.
export function jointPrompt(text:string,words:Vocabulary):JointPrompt|undefined{
 const polite=(s:string)=>skip(skip(s,words.polite),words.assist);
 const raw=text.trim();
 const value=prefix(raw,words.names)?strip(skip(raw,words.names)):raw;
 const command=prefix(value,words.commands);
 let body=value,explicit=false;
 if(command&&atBoundary(value.slice(command.length))){
  body=strip(value.slice(command.length));explicit=true;
 }else{
  const lead=polite(value);
  const start=prefix(lead,words.create)?skip(skip(lead,words.create),words.units):lead;
  const rest=skip(start,words.services),label=prefix(rest,words.labels);
  if(label&&atBoundary(rest.slice(label.length))){
   body=strip(rest.slice(label.length));explicit=true;
  }
 }
 const first=body.split(/\r?\n/u,1)[0]!.trim().replace(/[。！!]+$/u,'');
 if(prefix(first,words.exclude)||words.question.some(word=>first.endsWith(word)))return;
 const fallback=explicit?{goal:body}:undefined;
 const rest=skip(polite(body),words.assign);
 const a=handle.exec(rest)?.[0];
 if(!a)return fallback;
 const after=rest.slice(a.length),gap=space(after);
 const joint=prefix(gap,words.join),sep=joint||prefix(gap,words.separators);
 if(!sep&&after===gap)return fallback;
 const next=space(gap.slice(sep.length));
 const b=handle.exec(next)?.[0];
 if(!b)return fallback;
 const marked=/^[@＠]/u.test(a)&&/^[@＠]/u.test(b);
 const tail=next.slice(b.length).trimStart();
 const action=prefix(tail,words.actions);
 const directed=body!==rest,paired=!!action||!!prefix(tail,words.pairedActions);
 if(prefix(tail,words.ambiguous)||prefix(tail,words.join)||/^[，,]\s*[@＠a-z0-9]/iu.test(tail))return fallback;
 if(!(explicit&&(marked||sep&&(directed||paired||joint))||paired&&(marked||directed&&sep)))return fallback;
 const goal=strip(action?skip(tail.slice(action.length),words.optional):tail);
 if(prefix(goal,words.exclude))return;
 return {goal,recipients:[name(a),name(b)]};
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
