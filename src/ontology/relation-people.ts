import {KTeamError,record} from '../errors.js';
import {replyIdValid} from '../service/assistant-daily-replies.js';
import {digest} from './evidence.js';
import {safeSourceText} from './extract.js';
import type {Interaction} from './relation-types.js';
import {cloudReader,type yunzhijiaProfile} from './yunzhijia.js';
import type {Connectors} from './relation-source.js';

type Profile=Awaited<ReturnType<typeof yunzhijiaProfile>>;
type Row=Record<string,unknown>;
type Target={id:string;role:Interaction};
export type Collaboration={key:string;name:string;role:Interaction};

const valid=(id:unknown):id is string=>typeof id==='string'&&replyIdValid(id);
const object=(v:unknown):Row=>v&&typeof v==='object'&&!Array.isArray(v)?v as Row:{};
export function personName(value:unknown,id?:string){
  if(typeof value!=='string')return;
  const name=value.trim();
  if(!name||name===id||name.length>48||/[\p{Cc}\p{Cf}\p{Cs}<>…@]/u.test(name))return;
  if(cloudReader.excerpt(name,48)!==name||!safeSourceText(name))return;
  return name;
}

// A room membership, a forwarded author's name and text that looks like an
// @mention are all insufficient. Only connector-supplied addressing counts.
export function messageTargets(m:Row,owner:string,authors?:ReadonlyMap<string,string>){
  const author=m.fromOpenId;
  if(!valid(author))return [];
  const targets=new Map<string,Interaction>();
  const slots=[m,object(m.param),object(m.extFields)];
  const add=(recipient:unknown,reply:boolean)=>{
    if(!valid(recipient)||recipient===author||author!==owner&&recipient!==owner)return;
    const out=author===owner;
    const id=out?recipient:author;
    if(reply||!targets.has(id))targets.set(id,reply?out?'reply_out':'reply_in':out?'mention_out':'mention_in');
  };
  const replies=new Set(slots.map(row=>row.replyMsgId).filter(valid));
  const recipients=new Set(slots.map(row=>row.replyOpenId).filter(valid));
  if(replies.size===1&&recipients.size===1){
    const ref=[...replies][0]!,recipient=[...recipients][0]!;
    const authorOfOriginal=authors?.get(ref);
    if(ref!==m.msgId&&(!authorOfOriginal||authorOfOriginal===recipient))add(recipient,true);
  }
  for(const row of slots){
    if(slots.some(s=>s.notifyToAll===true))continue;
    for(const ids of [row.atOpenIds,row.mentionOpenIds,row.notifyToOpenIds]){
      if(Array.isArray(ids)&&ids.length<=30)for(const id of ids)add(id,false);
    }
  }
  return [...targets].map(([id,role])=>({id,role}));
}

// Only account-local edges survive the read. The temporary ID map is not a
// contact list and is discarded at the end of this collection.
export function collaborationReader(connector:Connectors,profile:Profile,signal:AbortSignal){
  const {id:owner,account}=profile;
  const known=new Map<string,string>();
  const read=async(args:string[],jq:string)=>{
    try{return await cloudReader.read(connector,signal,args,jq);}
    catch(e){
      signal.throwIfAborted();
      if(e instanceof KTeamError&&e.status===403)throw e;
      throw new KTeamError('ontology_source_unavailable',502);
    }
  };
  const fail=()=>new KTeamError('ontology_source_unavailable',502);
  const resolve=(targets:Target[])=>targets.flatMap(({id,role}):Collaboration[]=>{
    const name=known.get(id);
    return name&&id!==owner?[{key:digest([account,id]),name,role}]:[];
  });
  return {
    async group(messages:Map<string,Target[]>){
      const ids=[...new Set([...messages.values()].flat().map(t=>t.id))].filter(id=>!known.has(id));
      for(let i=0;i<ids.length;i+=30){
        const batch=ids.slice(i,i+30);
        const r=await read(['contact','user','get',...batch.flatMap(id=>['--open-id',id])],
          '{success,data:{list:[.data.list[]|{openId,name}]}}');
        if(!Array.isArray(r.list))throw fail();
        for(const item of r.list){
          const {openId,name}=record(item);
          // Cross-organization work groups can include other employers.
          // Resolve only the exact addressed ID, never infer employment.
          if(!valid(openId)||!batch.includes(openId))continue;
          const display=personName(name,openId);
          if(display)known.set(openId,display);
        }
      }
      return new Map([...messages].map(([key,peers])=>[key,resolve(peers)]));
    },
    async calendar(id:string,entry:Row){
      if(!valid(id))throw fail();
      const r=await read(['calendar','event','participants','--id',id],
        '{success,data:{count:.data.count,list:[.data.list[]|{openid,personName}]}}');
      if(!Array.isArray(r.list)||r.count!=null&&r.count!==r.list.length)throw fail();
      const members=new Map<string,string>();
      let listed=entry.openid===owner;
      for(const item of [...r.list,entry]){
        const {openid,personName:label}=record(item);
        if(!valid(openid))continue;
        if(openid===owner){listed=true;continue;}
        const name=personName(label,openid);
        if(name)members.set(openid,name);
      }
      if(!listed)return [];
      // A shared calendar entry does not establish attendance or an exchange.
      return [...members].map(([peer,name]):Collaboration=>({key:digest([account,peer]),name,role:'calendar'}));
    },
  };
}
