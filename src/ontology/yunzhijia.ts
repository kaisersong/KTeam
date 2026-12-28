import {createHash} from 'node:crypto';
import {redactSecrets} from '../../runtime-core/src/shared/stream-safety/redact.js';
import {KTeamError, fields, record} from '../errors.js';
import {yzjTimestamp} from '../service/assistant-calendar-source.js';
import {replyIdValid} from '../service/assistant-daily-replies.js';
import type {EnterpriseConnectors} from '../service/enterprise-connectors.js';
import type {Observation} from './types.js';

type Connector = Pick<EnterpriseConnectors,'dailyYzj'>;
type Row = Record<string, unknown>;
export type YunzhijiaRecord = Observation & {kind:'message'|'meeting'};
export type YunzhijiaRange = {from:string; to:string; groupIds:string[]; meetings:boolean; maxPages?:number};

const day = 86_400_000;
const digest = (...parts:unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const value = (v:unknown) => typeof v === 'string' ? v.trim() : '';
const changed = () => new KTeamError('ontology_source_changed',409);
const invalid = () => new KTeamError('ontology_range_invalid');
const date = (at:number) => new Date(at+8*3600000).toISOString().slice(0,10);
function midnight(input:string) {
  if (typeof input !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input)) throw invalid();
  const at = Date.parse(input+'T00:00:00+08:00');
  if (!Number.isFinite(at) || date(at)!==input) throw invalid();
  return at;
}
function stamp(v:unknown) {
  if (typeof v==='string' && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d{3})?$/.test(v))
    return Date.parse(v.replace(' ','T') + '+08:00');
  return yzjTimestamp(v);
}
function excerpt(v:unknown,limit=512) {
  const text = value(v);
  if (!text || /密码|口令|验证码|密钥|私钥|身份证|银行卡|private key/i.test(text)) return '';
  const safe = redactSecrets(text);
  if (safe.redacted || safe.warnings.length) return '';
  return text.replace(/<[^>]{1,300}>|[a-z][\w+.-]{0,14}:\/\/\S+|[\w.+-]*@[\p{L}\p{N}._-]+|(?:\+?\d[ ()-]?){7,}|[\w-]{24,}/giu,'…')
    .replace(/[\p{Cc}\p{Cf}]+/gu,' ').trim().slice(0,limit);
}

export async function yunzhijiaProfile(connector:Connector,signal?:AbortSignal) {
  signal?.throwIfAborted();
  const user = record(await connector.dailyYzj(['whoami'],signal));
  if (user.tokenStatus==='expired' || !value(user.orgId) || !value(user.openId)) throw new KTeamError('yzj_login_required',403);
  return {account:digest(user.orgId,user.openId),id:value(user.openId),name:value(user.name)};
}
export async function yunzhijiaAccount(connector:Connector,signal?:AbortSignal) {
  return (await yunzhijiaProfile(connector,signal)).account;
}

// Project only the fields needed for the observation. Group names are only requested for the picker.
const groups = (names:boolean) => '{success:.success,data:{more:.data.more,list:[.data.list[]|select(.groupType==2)|{groupId,groupType'+(names?',groupName':'')+'}]}}';
const messages = '{success:.success,data:{groupId:.data.groupId,groupType:.data.groupType,more:.data.more,list:[.data.list[]|{groupId,groupType,msgId,msgType,sendTime,fromOpenId,content:(.content|if type=="string" then .[:900] else null end)}]}}';
const calendar = '{success:.success,data:{more:.data.more,list:[.data.list[]|{id,title,meetingStatus,cancelDate,cancelReason,record,roomId,startDate,endDate,doneTime,openid}]}}';
const minutes = '{success:.success,data:(.data|{id,startDate,endDate,cancelTime,cancelReason,content:(.recordInfo.content|if type=="string" then .[:900] else null end)})}';

function rows(page:Row) {
  if (!Array.isArray(page.list)) throw new KTeamError('ontology_source_unavailable',502);
  return page.list.map(record);
}

async function recentGroups(connector:Connector,signal?:AbortSignal,required?:ReadonlySet<string>) {
  const result = new Map<string,string>();
  const pending = required && new Set(required);
  for (let page=1;page<=5 && (!pending || pending.size);page++) {
    signal?.throwIfAborted();
    const recent = record(await connector.dailyYzj([
      'im','group','recent','--limit','20','--page',String(page),'--jq',groups(!pending),
    ],signal));
    for (const group of rows(recent)) {
      const id = value(group.groupId);
      if (group.groupType!==2 || !replyIdValid(id)) continue;
      if (pending) pending.delete(id);
      else result.set(id,excerpt(group.groupName).slice(0,128) || '未命名群聊');
    }
    if (recent.more!==true) break;
  }
  if (pending?.size) throw new KTeamError('ontology_group_unverified',403);
  return [...result].map(([id,name])=>({id,name}));
}

export async function yunzhijiaGroups(connector:Connector,signal?:AbortSignal) {
  const account = await yunzhijiaAccount(connector,signal);
  const items = await recentGroups(connector,signal);
  if (await yunzhijiaAccount(connector,signal)!==account) throw changed();
  return items;
}

async function read(connector:Connector, signal:AbortSignal|undefined, args:string[], projection:string) {
  signal?.throwIfAborted();
  return record(await connector.dailyYzj([...args,'--jq',projection],signal,1024*1024));
}

const routing='replyMsgId,replyOpenId,atOpenIds,mentionOpenIds,notifyToOpenIds,notifyToAll';
const interactionFields=routing+',param:(.param|if type=="object" then {'+routing+'} else null end),extFields:(.extFields|if type=="object" then {'+routing+'} else null end)';
async function history(connector:Connector, signal:AbortSignal|undefined, groupId:string, cursor:string,full=false,people=false) {
  const mode = cursor ? ['old','--msg-id',cursor] : ['newest'];
  const projection=people?messages.replace('fromOpenId,','fromOpenId,'+interactionFields+','):messages;
  const page = await read(connector,signal,['im','message','list','--group-id',groupId,'--type',...mode,'--limit','20'],
    full?projection.replace('.[:900]','.[:12000]'):projection);
  if (page.groupId!==groupId || (page.groupType!=null && page.groupType!==2)) throw changed();
  const entries = rows(page).map(msg=>{
    const time = stamp(msg.sendTime), id = value(msg.msgId);
    if (!replyIdValid(id) || !Number.isFinite(time) || (msg.groupId!=null && msg.groupId!==groupId) ||
        (msg.groupType!=null && msg.groupType!==2)) throw changed();
    return {time,id,msg};
  });
  return {entries,more:page.more};
}

function messageDigest(msg:Row) {
  return digest(msg.content,msg.msgType,msg.sendTime,msg.fromOpenId);
}

async function meetingEvidence(connector:Connector,signal:AbortSignal|undefined,entry:Row,full=false) {
  const start = stamp(entry.startDate), finish = stamp(entry.endDate), id = value(entry.id);
  // Disambiguate a separated calendar date from contact numbers before
  // scrubbing. In particular, keep the version digit in "3.2 2027-01-22".
  const title = excerpt(value(entry.title).replace(
    /(?<!\S)(20\d\d)-?(0[1-9]|1[0-2])-?(0[1-9]|[12]\d|3[01])(?!\S)/g,'$1年$2月$3日'));
  // Historical lists may use status 1 for both completed and cancelled occurrences.
  // Keep only completed meeting records. A calendar entry never proves attendance.
  if (!replyIdValid(id) || !title || !(finish>start && stamp(entry.doneTime)>=start) ||
      value(entry.cancelReason) || stamp(entry.cancelDate)>0 || !['0','1'].includes(String(entry.meetingStatus)) ||
      !(value(entry.roomId) || entry.record===true || /会议|讨论|评审|例会|沟通|培训|对齐|交流|复盘|汇报|分享|研讨|周会|宣讲|workshop/i.test(title))) return;
  let content:unknown;
  if (entry.record===true) {
    const detail = await read(connector,signal,['calendar','event','get','--id',id],full?minutes.replace('.[:900]','.[:12000]'):minutes);
    if (detail.id!==id || stamp(detail.startDate)!==start || stamp(detail.endDate)!==finish ||
        stamp(detail.cancelTime)>0 || value(detail.cancelReason)) throw changed();
    content = detail.content;
  }
  const note = excerpt(content,full?12000:512);
  const fingerprint = digest(start,finish,entry.title,entry.openid,entry.record,content);
  return {id,start,text:note?title+'\n'+note:title,hasNote:!!note,fingerprint};
}

type Locator = {id:string;fingerprint:string} & ({groupId:string;cursor:string}|{start:number});

export const cloudReader={stamp,date,read,history,meetingEvidence,calendar,excerpt};

// Keep this closure separate from collection: retain only identifiers, timestamps and digests.
function verifier(connector:Connector, account:string, index:ReadonlyMap<string,Locator & {version:string}>) {
  type Source = {sourceId:string;version:string};
  const readBatch = async (sources:Source[],signal?:AbortSignal)=>{
    const refs = sources.map(({sourceId,version})=>{
      const loc = index.get(sourceId);
      if (!loc || loc.version!==version) throw changed();
      return {sourceId,loc};
    });
    if (await yunzhijiaAccount(connector,signal)!==account) throw changed();
    const ids = new Set(refs.flatMap(({loc})=>'groupId' in loc?[loc.groupId]:[]));
    if (ids.size) await recentGroups(connector,signal,ids);
    const messages = new Map<string,Awaited<ReturnType<typeof history>>>();
    const meetings = new Map<string,Row[]>();
    const result = new Map<string,string>();
    for (const {sourceId,loc} of refs) {
      signal?.throwIfAborted();
      if ('groupId' in loc) {
        // Newer activity can push the oldest hit off the original page.
        // Re-anchor at most twice, never matching a replacement by text.
        let cursor = loc.cursor;
        for (let attempt=0;attempt<3;attempt++) {
          const key = digest(loc.groupId,cursor);
          if (!messages.has(key)) messages.set(key,await history(connector,signal,loc.groupId,cursor));
          const {entries,more} = messages.get(key)!;
          const hits = entries.filter(entry=>entry.id===loc.id);
          if (hits.length) {
            if (hits.length!==1 || messageDigest(hits[0]!.msg)!==loc.fingerprint) throw changed();
            result.set(sourceId,excerpt(hits[0]!.msg.content));
            break;
          }
          if (!entries.length || more!==true) break;
          const earliest = entries.reduce((a,b)=>a.time<=b.time?a:b);
          if (earliest.id===cursor) break;
          cursor = earliest.id;
        }
        if (!result.has(sourceId)) throw changed();
      } else {
        const when = date(loc.start);
        if (!meetings.has(when)) meetings.set(when,rows(await read(connector,signal,
          ['calendar','event','list','--start',when,'--end',when],calendar)));
        const hits = meetings.get(when)!.filter(entry=>entry.id===loc.id && stamp(entry.startDate)===loc.start);
        const event = hits.length===1 ? await meetingEvidence(connector,signal,hits[0]!) : undefined;
        if (!event || event.fingerprint!==loc.fingerprint) throw changed();
        result.set(sourceId,event.text);
      }
    }
    if (await yunzhijiaAccount(connector,signal)!==account) throw changed();
    signal?.throwIfAborted();
    return result;
  };
  return {readBatch, verify:async (sourceId:string,version:string,signal?:AbortSignal)=>{
    await readBatch([{sourceId,version}],signal);
  }};
}

export async function collectYunzhijia(input:YunzhijiaRange, connector:Connector, signal?:AbortSignal) {
  fields(record(input),['from','to','groupIds','meetings','maxPages']);
  const from = midnight(input.from), until = midnight(input.to)+day, maxPages = input.maxPages??45;
  if (until<=from || until-from>180*day || typeof input.meetings!=='boolean' ||
      !Array.isArray(input.groupIds) || input.groupIds.length>5 || (!input.meetings && !input.groupIds.length) ||
      input.groupIds.some(id=>typeof id!=='string' || !replyIdValid(id)) ||
      !Number.isInteger(maxPages) || maxPages<1 || maxPages>50) throw invalid();
  const selected = new Set(input.groupIds), includeMeetings = input.meetings;
  const account = await yunzhijiaAccount(connector,signal);
  const verifyAccount = async () => {
    if (await yunzhijiaAccount(connector,signal)!==account) throw changed();
  };

  // The history endpoint also accepts direct conversations. Check the group type before reading any messages.
  await recentGroups(connector,signal,selected);

  const stats = {groups:selected.size, messagePages:0, messagesRead:0, calendarWindows:0, eventsRead:0, minutes:0};
  const found = new Map<string,YunzhijiaRecord>();
  const locators = new Map<string,Locator & {version:string}>();
  let partial = false;
  function add(kind:YunzhijiaRecord['kind'], scope:string, occurredAt:number, text:string, author:unknown, ref:Locator) {
    if (!text) return;
    const sourceId = digest(scope,ref.id,kind==='meeting' ? occurredAt : null);
    const actor = value(author) ? digest(account,author) : undefined;
    const version = digest(text,occurredAt,actor);
    const existing = locators.get(sourceId);
    if (existing && existing.fingerprint!==ref.fingerprint) throw changed();
    if (!existing) locators.set(sourceId,{...ref,version});
    found.set(sourceId,{kind,scope,sourceId,occurredAt,text,actor,version});
  }

  for (const groupId of selected) {
    await verifyAccount();
    const scope = digest(account,'group',groupId);
    const cursors = new Set<string>();
    let cursor = '';
    for (let p=0;p<maxPages;p++) {
      const anchor = cursor;
      const {entries,more} = await history(connector,signal,groupId,anchor);
      stats.messagePages++;
      stats.messagesRead+=entries.length;
      let earliest = Infinity;
      for (const {time,id,msg} of entries) {
        if (time<earliest) { earliest=time; cursor=id; }
        if (time>=from && time<until && ['text','md','richText'].includes(value(msg.msgType)))
          add('message',scope,time,excerpt(msg.content),msg.fromOpenId,{id,groupId,cursor:anchor,fingerprint:messageDigest(msg)});
      }
      if (earliest<from || more===false) break;
      if (!entries.length || cursors.has(cursor) || p+1===maxPages) { partial=true; break; }
      cursors.add(cursor);
    }
  }

  if (includeMeetings) {
    await verifyAccount();
    const scope = digest(account,'calendar');
    for (let at=from;at<until;at+=14*day) {
      const end = Math.min(at+14*day,until);
      const page = await read(connector,signal,['calendar','event','list','--start',date(at),'--end',date(end-day)],calendar);
      stats.calendarWindows++;
      if (page.more===true) partial=true;
      for (const entry of rows(page)) {
        stats.eventsRead++;
        const start = stamp(entry.startDate);
        if (!(start>=at && start<end)) continue;
        const event = await meetingEvidence(connector,signal,entry);
        if (!event) continue;
        if (event.hasNote) stats.minutes++;
        add('meeting',scope,start,event.text,entry.openid,{id:event.id,start,fingerprint:event.fingerprint});
      }
    }
  }
  await verifyAccount();
  signal?.throwIfAborted();
  return {account, records:[...found.values()].sort((a,b)=>a.occurredAt-b.occurredAt), partial, stats,
    ...verifier(connector,account,locators)};
}
