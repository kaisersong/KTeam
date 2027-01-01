/** Mention selections are identities, never permissions or a writable roster. */
export interface MentionMember {address:string;name:string}
export function botMentionMembers(bots:ReadonlyArray<{id:string;name:string}>):MentionMember[]{
 const names=bots.map(bot=>bot.name.replace(/ · KTeam .+$/u,''));
 const counts=new Map<string,number>();
 for(const name of names)counts.set(name,(counts.get(name)??0)+1);
 return bots.map((bot,i)=>({address:mentionAgentAddress(bot.id),name:counts.get(names[i]!)===1?names[i]!:names[i]+' ('+bot.id+')'}));
}
export interface MentionToken extends MentionMember {start:number;end:number}
export function rebaseMentions(before:string,after:string,tokens:MentionToken[]):MentionToken[]{
 if(before===after)return tokens;
 let start=0;while(start<before.length&&start<after.length&&before[start]===after[start])start++;
 let end=before.length,nextEnd=after.length;while(end>start&&nextEnd>start&&before[end-1]===after[nextEnd-1]){end--;nextEnd--;}
 const delta=nextEnd-end;
 return tokens.flatMap(token=>token.end<=start?[token]:token.start>=end?[{...token,start:token.start+delta,end:token.end+delta}]:[]).filter(token=>after.slice(token.start,token.end)==='@'+token.name);
}
export function mentionQuery(text:string,cursor:number){
 const prefix=text.slice(0,cursor),match=/(?:^|[\s，。！？：:（(])@([^@\n]*)$/.exec(prefix);
 return match?{start:cursor-match[1]!.length-1,end:cursor,query:match[1]!}:undefined;
}
export function selectedMentions(text:string,tokens:MentionToken[],members:MentionMember[]):string[]{
 return [...new Set(tokens.filter(token=>text.slice(token.start,token.end)==='@'+token.name&&members.some(member=>member.address===token.address)).map(token=>token.address))];
}
/** Only persisted, validated human envelopes may direct a user-origin group reply. */
export function groupMentionTargets(message:any):string[]{
 const envelope=message?.sender?.kind==='user'&&message?.sourceRef?.kind==='aimp_l0'?message.sourceRef.envelope:undefined;
 return Array.isArray(envelope?.mentions)?envelope.mentions.filter((value:unknown):value is string=>typeof value==='string'):[];
}
export function mentionAgentAddress(id:string){return 'agent://kteam.local/'+encodeURIComponent(id);}

export function unquotedText(text:string){
 return text
  .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\1[`~]*[ \t]*$|(?![\s\S]))/gm,' ')
  .replace(/^\s*>[^\n]*/gm,' ')
  .replace(/(`+)[^\n]*?\1/g,' ');
}

/** Resolve plain-text Bot mentions against the current roster. Ignore quoted code and ambiguous names. */
export function plainMentionTargets(text:string,members:MentionMember[],scope:'anywhere'|'leading'='anywhere'):string[]{
 const names=new Map<string,Set<string>>();
 for(const {address,name} of members){
  const key=name.trim().toLowerCase();
  if(!key)continue;
  const addresses=names.get(key)??new Set<string>();
  addresses.add(address);
  names.set(key,addresses);
 }
 const longestFirst=[...names.entries()].sort(([a],[b])=>b.length-a.length);
 const visible=unquotedText(text).toLowerCase();
 let end=0;
 const targets=new Set<string>();
 for(const match of visible.matchAll(/(?:^|[\s,，。！？：:、;；（(「『【\[])@/g)){
  const start=match.index+match[0].length;
  if(scope==='leading'&&!/^[ \t,，、]*$/.test(visible.slice(end,start-1)))break;
  const rest=visible.slice(start);
  const resolved=longestFirst.find(([name])=>rest.startsWith(name)&&
   /^(?:$|[\s,，。!?！？：:、;；）)」』】\]]|\.(?![\p{L}\p{N}_]))/u.test(rest.slice(name.length)));
  if(resolved?.[1].size===1){
   end=start+resolved[0].length;
   for(const address of resolved[1])targets.add(address);
  }else if(scope==='leading')break;
 }
 return [...targets];
}
