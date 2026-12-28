import {digest} from './evidence.js';
import {day,groupScope,mismatch,unusable,type Connectors,type Group,type Reader} from './relation-source.js';
import {row,unwrap,list,wecomList,wecomTime,timestamp,event,string} from '../service/enterprise-read.js';
import type {EnterpriseCliProvider} from '../protocol/enterprise-cli.js';
import type {SourceItem} from './relation-extract.js';
import {safeSourceText} from './extract.js';

type Row=Record<string,unknown>;
const iso=(n:number)=>new Date(n).toISOString();
const id=(value:unknown)=>{
  if(typeof value==='number'&&Number.isSafeInteger(value))return String(value);
  if(typeof value!=='string'||!/^[A-Za-z0-9_+/=:@.-]{1,512}$/.test(value)||value.startsWith('-'))throw unusable();
  return value;
};

function messageText(value:unknown):string{
  if(typeof value==='string'){
    const s=value.trim();
    if(s.startsWith('{')&&s.endsWith('}')){
      try{return messageText(JSON.parse(s));}catch{return '';}
    }
    return safeSourceText(s);
  }
  if(Array.isArray(value))return value.map(messageText).filter(Boolean).join(' ').slice(0,12000);
  const part=row(value);
  if(part.tag&&part.tag!=='text'&&part.tag!=='a')return '';
  return part.text!==undefined?messageText(part.text):part.content!==undefined?messageText(part.content):'';
}

// A short or empty page is not proof of completion if the connector says more.
// The cursor never leaves the host and is valid only for this exact read.
function continuation(envelope:unknown,data:unknown){
  const meta={...row(envelope),...row(data)};
  const next=meta.nextPageToken??meta.next_page_token??meta.nextCursor??meta.next_cursor??meta.page_token??
    row(meta.nextPage).pageToken??row(meta.nextPage).nextPageToken??row(meta.nextPage).cursor;
  const more=meta.has_more??meta.hasMore??meta.more;
  if(Array.isArray(meta.failures)&&meta.failures.length||
     typeof meta.failedCount==='number'&&meta.failedCount>0)throw unusable();
  if(more===false||more===0||meta.complete===true){
    if(meta.complete===false||meta.truncated===true||meta.partial===true||more&&meta.complete===true)throw unusable();
    return '';
  }
  if(next!==undefined&&next!==null&&next!==''){
    const cursor=String(next);
    if(cursor.length>8192||/[\p{Cc}\p{Cf}]/u.test(cursor)||cursor.startsWith('-')||typeof next==='object')throw unusable();
    return cursor;
  }
  if(more||meta.complete===false||meta.partial===true||meta.truncated===true)throw unusable();
  return '';
}

export function enterpriseReader(connector:Connectors,provider:EnterpriseCliProvider,account:string,signal:AbortSignal):Reader{
  const lark=provider==='feishu',ding=provider==='dingtalk';
  async function pages(args:(cursor:string)=>string[],items:(data:unknown)=>Row[]){
    const rows:Row[]=[],seen=new Set<string>();
    let cursor='';
    do{
      signal.throwIfAborted();
      if(!connector.dailyEnterpriseRead||seen.has(cursor)||seen.size>=2000)throw unusable();
      seen.add(cursor);
      const envelope=await connector.dailyEnterpriseRead(provider,args(cursor),signal,2*1024*1024);
      const data=unwrap(envelope,provider);
      rows.push(...items(data));
      cursor=continuation(envelope,data);
    }while(cursor);
    return rows;
  }
  const flag=(cursor:string,key='--page-token')=>cursor?[key,cursor]:[];
  const wecom=(from:number,to:number)=>({begin_time:wecomTime(from),end_time:wecomTime(Math.max(from+1000,to))});
  return {
    async groups(from,to){
      const entries=await pages(cursor=>lark
        ?['im','+chat-list','--as','user','--types','group','--page-size','50',...flag(cursor),'--format','json']
        :ding?['chat','+chat-list-all','--limit','100',...flag(cursor,'--cursor'),'--format','json']
        :['chat','groups','list','--json',JSON.stringify({...wecom(from,to),cursor:cursor||undefined})],
        data=>lark?list(data,'chats','items'):ding?list(data,'groups','groupList','chats','conversations','list','items'):wecomList(data,'chats'));
      const result=new Map<string,Group>();
      for(const entry of entries){
        const mode=string(entry.chat_mode??entry.conversationType??entry.chat_type).toLowerCase();
        if(mode&&mode!=='group'&&mode!=='group_chat'||['dissolved','dissolved_save'].includes(string(entry.chat_status)))continue;
        const key=id(entry.chat_id??entry.openConversationId??entry.group_id??entry.conversationId??entry.groupId);
        const last=timestamp(entry.lastMsgCreateAt??entry.last_msg_time);
        const name=string(entry.name??entry.chat_name??entry.group_name??entry.groupName);
        result.set(key,{id:key,scope:groupScope(account,key),last,name,marker:Number.isFinite(last)?digest([last]):''});
      }
      return [...result.values()];
    },
    async messages(group,from,to){
      const {scope}=group;
      // Read forward from the lower bound. A backwards scan of a quiet group
      // can repeat the same empty page at the start of a time window.
      const range=['--start',iso(from),'--end',iso(to+1),'--order',ding?'asc':'desc','--no-reactions','--format','json'];
      const entries=await pages(cursor=>lark
        ?['im','+chat-messages-list','--as','user','--chat-id',group.id,'--page-size','20',...range,...flag(cursor)]
        :ding?['chat','+chat-messages','--open-conversation-id',group.id,'--limit','20',...range,...flag(cursor)]
        :['chat','messages','list','--json',JSON.stringify({chat_id:group.id,...wecom(from,to),cursor:cursor||undefined})],
        data=>lark||ding?list(data,'messages','items','list'):wecomList(data,'messages'));
      const found=new Map<string,SourceItem>();
      for(const e of entries){
        const groupId=e.chat_id??e.openConversationId??e.group_id??e.conversationId;
        if(groupId!==undefined&&String(groupId)!==group.id||['p2p','direct','single'].includes(string(e.chat_mode??e.conversationType??e.chat_type).toLowerCase()))throw mismatch();
        const at=timestamp(e.create_time??e.createTime??e.createAt??e.send_time??e.msg_time??e.sendTime);
        if(!Number.isFinite(at))throw unusable();
        if(at<from||at>to||e.deleted===true||e.recalled===true||e.is_deleted===true)continue;
        const text=messageText(row(e.body).content??e.text??e.content??e.msgContent??row(e.mixed).items);
        if(!text)continue;
        const raw=e.message_id??e.messageId??e.msg_id??e.msgId;
        const key=provider==='wecom'&&!raw?digest([at,e.userid??e.sender_id??e.sender,e.msg_type,text]):id(raw);
        const sourceId=digest([scope,key]),version=digest([at,text]);
        if(found.has(sourceId)&&found.get(sourceId)?.version!==version)throw mismatch();
        found.set(sourceId,{kind:'message',scope,sourceId,occurredAt:at,text,version});
      }
      return [...found.values()];
    },
    async calendar(from,to){
      const scope=digest([account,'calendar']),found=new Map<string,SourceItem>();
      const span=lark?day:5*day;
      let partial=false;
      for(let at=from;at<=to;at+=span){
        const end=Math.min(to,at+span-1);
        const args=['--start',iso(at),'--end',iso(end+1),'--format','json'];
        let entries:Row[];
        if(lark||ding)entries=await pages(cursor=>{
          if(lark&&cursor)throw unusable();
          return lark?['calendar','+agenda','--as','user',...args]:['calendar','event','list',...args,'--limit','100',...flag(cursor,'--cursor')];
        },data=>list(data,'items','events','eventList'));
        else{
          const [meetings,schedules]=await Promise.allSettled([
            pages(cursor=>['meeting','list','--json',JSON.stringify({...wecom(at,end),limit:100,cursor:cursor||undefined})],
              data=>[...wecomList(data,'created_meetings'),...wecomList(data,'attended_meetings')]),
            pages(cursor=>{
              if(cursor)throw unusable();
              return ['calendar','schedules','list','--json',JSON.stringify(wecom(at,end))];
            },data=>wecomList(data,'schedule_list')),
          ]);
          signal.throwIfAborted();
          if(meetings.status==='rejected'&&schedules.status==='rejected')throw unusable();
          if(meetings.status==='rejected'||schedules.status==='rejected')partial=true;
          entries=[...schedules.status==='fulfilled'?schedules.value:[],...meetings.status==='fulfilled'?meetings.value:[]];
        }
        for(const e of entries){
          const meeting=event(e);
          if(!meeting||meeting.start<from||meeting.end>to)continue;
          const text=safeSourceText(meeting.title,true);
          if(!text)continue;
          const meetingId=string(e.meeting_id??row(e.meeting).meeting_id);
          if(!meetingId&&!e.meeting_room&&!e.vchat&&!e.onlineMeeting&&!e.conference&&!e.meeting_url&&
             !(Array.isArray(e.attendees)&&e.attendees.length>1)&&
             !/会议|讨论|评审|例会|沟通|培训|对齐|交流|复盘|汇报|分享|研讨|周会|宣讲|workshop|meeting|review|standup|sync\b/i.test(text))continue;
          const sourceId=digest([scope,meetingId||meeting.id,meeting.start]);
          found.set(sourceId,{kind:'meeting',scope,sourceId,occurredAt:meeting.start,text,version:digest([text,meeting.end])});
        }
      }
      return {records:[...found.values()],partial};
    },
  };
}
