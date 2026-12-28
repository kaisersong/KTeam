import type {EnterpriseConnectors} from '../service/enterprise-connectors.js';
import {KTeamError} from '../errors.js';
import {setTimeout as wait} from 'node:timers/promises';
import {replyIdValid} from '../service/assistant-daily-replies.js';
import {digest} from './evidence.js';
import {cloudReader,yunzhijiaAccount} from './yunzhijia.js';
import type {SourceItem} from './relation-extract.js';
import type {PullSource} from './relation-types.js';

export type Connectors=Pick<EnterpriseConnectors,'dailyYzj'>&Partial<Pick<EnterpriseConnectors,'dailyEnterpriseIdentity'|'dailyEnterpriseRead'>>;
export type Group={id:string;scope:string;last:number;marker:string;name?:string};
export type Reader={
  groups:(from:number,to:number)=>Promise<Group[]>;
  messages:(group:Group,from:number,to:number)=>Promise<SourceItem[]>;
  calendar:(from:number,to:number)=>Promise<{records:SourceItem[];partial?:boolean}>;
};
export const day=86400000;
export const unusable=()=>new KTeamError('ontology_source_unavailable',502);
export const mismatch=()=>new KTeamError('ontology_source_changed',409);
export const groupScope=(account:string,id:string)=>digest([account,'group',id]);

export async function sourceIdentity(connector:Connectors,provider:PullSource,signal:AbortSignal){
  signal.throwIfAborted();
  if(provider==='yzj')return yunzhijiaAccount(connector,signal);
  const identity=await connector.dailyEnterpriseIdentity?.(provider,signal);
  if(!identity?.openId||!identity.connectedAt||identity.tokenStatus==='expired')throw unusable();
  return digest([provider,identity.orgId??null,identity.identityType,identity.openId]);
}

export function yunzhijiaReader(connector:Connectors,account:string,signal:AbortSignal):Reader{
  const {read,stamp,date,history,meetingEvidence,calendar,excerpt}=cloudReader;
  const cloud:Pick<Connectors,'dailyYzj'>={async dailyYzj(...args){
    for(let attempt=0;;attempt++){
      try{return await connector.dailyYzj(...args);}
      catch(e){
        if(attempt>=2||!(e instanceof KTeamError)||e.code!=='daily_source_unavailable')throw e;
        await wait(750*(attempt+1),undefined,{signal});
      }
    }
  }};
  return {
    async groups(){
      const result=new Map<string,Group>(),seen=new Set<string>();
      for(let i=1;i<=2000;i++){
        const page=await read(cloud,signal,['im','group','recent','--limit','20','--page',String(i)],
          '{success,data:{more:.data.more,list:[.data.list[]|select(.groupType==2)|{groupId,groupType,groupName,lastMsgId,lastMsgSendTime}]}}');
        if(!Array.isArray(page.list)||typeof page.more!=='boolean')throw unusable();
        const ids:string[]=[];
        for(const group of page.list){
          if(group?.groupType!==2)continue;
          const id=group.groupId;
          if(typeof id!=='string'||!replyIdValid(id))throw unusable();
          ids.push(id);
          const last=stamp(group.lastMsgSendTime);
          const marker=group.lastMsgId?digest([group.lastMsgId,last]):'';
          result.set(id,{id,scope:groupScope(account,id),last,marker,name:group.groupName});
        }
        if(!page.more)return [...result.values()];
        const key=digest(ids);
        if(ids.length&&seen.has(key))throw unusable();
        seen.add(key);
      }
      throw unusable();
    },
    async messages({id,scope},from,to){
      const rows=new Map<string,SourceItem>(),seen=new Set<string>();
      let cursor='';
      for(let i=0;i<2000;i++){
        const {entries,more}=await history(cloud,signal,id,cursor,true);
        let earliest=Infinity;
        for(const {id:msgId,time,msg} of entries){
          if(time<earliest){earliest=time;cursor=msgId;}
          if(time<from||time>to)continue;
          const sourceId=digest([scope,msgId,null]),text=excerpt(msg.content,12000);
          if(!text)continue;
          const version=digest([text,time,msg.fromOpenId?digest([account,msg.fromOpenId]):undefined]);
          if(rows.has(sourceId)&&rows.get(sourceId)?.version!==version)throw mismatch();
          rows.set(sourceId,{kind:'message',scope,sourceId,occurredAt:time,text,version});
        }
        if(earliest<from||more===false)return [...rows.values()];
        if(more!==true||!entries.length||seen.has(cursor))throw unusable();
        seen.add(cursor);
      }
      throw unusable();
    },
    async calendar(from,to){
      const scope=digest([account,'calendar']),rows=new Map<string,SourceItem>();
      const midnight=Math.floor((from+8*3600000)/day)*day-8*3600000;
      for(let at=midnight;at<=to;at+=5*day){
        const end=Math.min(to,at+5*day-1);
        const page=await read(cloud,signal,['calendar','event','list','--start',date(at),'--end',date(end)],calendar);
        if(!Array.isArray(page.list)||page.more===true)throw unusable();
        for(const entry of page.list){
          const start=stamp(entry?.startDate);
          if(!Number.isFinite(start))throw unusable();
          if(start<Math.max(at,from)||start>end||stamp(entry.endDate)>to)continue;
          const event=await meetingEvidence(cloud,signal,entry,true);
          if(!event)continue;
          const sourceId=digest([scope,event.id,start]);
          if(rows.has(sourceId)&&rows.get(sourceId)?.version!==event.fingerprint)throw mismatch();
          rows.set(sourceId,{kind:'meeting',scope,sourceId,occurredAt:start,text:event.text,version:event.fingerprint});
        }
      }
      return {records:[...rows.values()]};
    },
  };
}
