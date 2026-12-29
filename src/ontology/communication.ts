import type {DatabaseSync} from 'node:sqlite';
import {redactSecrets} from '../../runtime-core/src/shared/stream-safety/redact.js';
import {digest} from './evidence.js';
import type {Feed} from './relation-store.js';
import type {CommunicationProfile,WorkHabit} from './relation-types.js';
import {entityKey,exactMentionSpan,incidentalSubject} from './mentions.js';

export const communicationSchema=
 'CREATE TABLE IF NOT EXISTS communication_features('+
 'seq INTEGER PRIMARY KEY REFERENCES origins(seq) ON DELETE CASCADE,'+
 'version TEXT NOT NULL,own INTEGER NOT NULL,units INTEGER NOT NULL,flags INTEGER NOT NULL);'+
 'CREATE INDEX IF NOT EXISTS interaction_actor ON interactions(actor,seq);'+
 'CREATE INDEX IF NOT EXISTS profile_examples ON communication_features(own,units) WHERE units>0;'+
 "CREATE INDEX IF NOT EXISTS recent_agenda ON origins(feed,occurred DESC) WHERE kind='meeting' AND removed=0;";

const traits={
 polite:/请(?!问)|麻烦|辛苦|谢谢|有劳|方便的话/,
 question:/[?？]|能否|可否|怎么样|有没有|什么|怎么|为什么|如何|[吗呢么][。！!]?$/u,
 openEnd:/[\p{L}\p{N}]$/u,
 evidence:/依据|数据|证据|验证|实测|原文|出处|截图|复现|结果|链接|明细/,
 options:/对比|比较|选项|优缺点|利弊|备选|方案|建议/,
 timing:/几点|多久|时间点|什么时候|最晚|截止|哪天|预计|排期|下班前|今天|明天/,
 owner:/负责人|谁来|谁在|谁负责|找谁|跟谁|哪位|对接人/,
 progress:/进展|进度|卡在|卡点|阻塞|到哪|怎么样了|跟进|下一步|落实|推进/,
};
type Trait=keyof typeof traits;
const keys=Object.keys(traits) as Trait[];
const bit=(key:Trait)=>1<<keys.indexOf(key);
const habits:WorkHabit[]=['evidence','options','timing','owner','progress'];
export type CommunicationFeature={own:number;units:number;flags:number};

// Only authenticated connector authorship counts. No examples, names, embeddings
// or free-form preferences are retained. A skipped sample still marks coverage.
export function communicationFeature(own:boolean,kind:unknown,input:unknown):CommunicationFeature{
 const empty={own:Number(own),units:0,flags:0};
 if(!own||kind!=='text'||typeof input!=='string'||input.length>300)return empty;
 const text=input.replace(/@[\p{L}\p{N}._-]+/gu,'').trim();
 if(!text||text.length>160||/[\p{Cc}\p{Cf}<>「」“”{}]|https?:|转发|引用|聊天记录|原消息|@|密码|口令|验证码|密钥|私钥|身份证|银行卡|(?:\d[ -]?){7,}/iu.test(text))return empty;
 const safe=redactSecrets(text);
 if(safe.redacted||safe.warnings.length||!/[\p{L}]/u.test(text))return empty;
 return {own:1,units:[...text].length,flags:keys.reduce((mask,key)=>traits[key].test(text)?mask|bit(key):mask,0)};
}

export function communicationWriter(db:DatabaseSync){
 const clear=db.prepare('DELETE FROM communication_features WHERE seq=?');
 const insert=db.prepare('INSERT INTO communication_features VALUES(?,?,?,?,?) ON CONFLICT(seq) DO UPDATE SET version=excluded.version,own=excluded.own,units=excluded.units,flags=excluded.flags WHERE version<>excluded.version OR own<>excluded.own OR units<>excluded.units OR flags<>excluded.flags');
 return (seq:number,version:string,feature?:CommunicationFeature)=>Number(feature?
  insert.run(seq,version,feature.own,feature.units,feature.flags).changes:clear.run(seq).changes);
}

type Sample={units:number;flags:number};
export function communicationProfile(rows:Sample[]):CommunicationProfile|undefined{
 if(rows.length<12)return;
 const n=rows.length;
 const count=(key:Trait)=>rows.reduce((sum,row)=>sum+Number(!!(row.flags&bit(key))),0);
 const median=rows.map(row=>row.units).sort((a,b)=>a-b)[Math.floor(n/2)]!;
 return {samples:n,median,concise:median<=22,polite:count('polite')>=n*.24,
  questioning:count('question')>=n*.28,openEnd:count('openEnd')>=n*.6,
  habits:habits.map(key=>({key,count:count(key)})).filter(row=>row.count>=Math.max(3,n*.045))
   .sort((a,b)=>b.count-a.count).slice(0,3)};
}

export type CommunicationQuery={group?:string;peerKey?:string;text:string;at:number};
export type CommunicationContext={
 profile?:CommunicationProfile; exchanges:number;outgoing:number;meetings:number;inGroup:boolean;sharedTopic:boolean;
 senderFrequency:number;groupShare:number;
};
const fromVisible=' FROM origins o JOIN streams s USING(feed,scope) ';
const visible=' WHERE o.feed=? AND o.removed=0 AND s.hidden=0 AND o.occurred>=? AND o.occurred<? ';
const feature=' JOIN communication_features c ON c.seq=o.seq AND c.version=o.version ';
const start=(feed:Feed,now:number)=>Math.max(feed.start,now-180*86400000);

export function ownerProfile(db:DatabaseSync,feed:Feed,now:number){
 const rows=db.prepare('SELECT c.units,c.flags FROM communication_features c CROSS JOIN origins o ON c.seq=o.seq AND c.version=o.version '+
  'CROSS JOIN streams s USING(feed,scope) '+visible+
  "AND o.kind='message' AND c.own=1 AND c.units>0 ORDER BY o.occurred DESC,o.seq DESC LIMIT 800").all(feed.id,start(feed,now),now);
 return communicationProfile(rows as Sample[]);
}

// All joins use the verified account and connector keys, never a display name.
// These are relevance signals, not evidence of assignment, approval or execution.
export function communicationReader(db:DatabaseSync,feed:Feed,now:number){
 const profile=ownerProfile(db,feed,now);
 const byPeer=db.prepare('SELECT i.role,o.scope FROM interactions i CROSS JOIN origins o USING(seq) CROSS JOIN streams s USING(feed,scope) '+visible+
  'AND i.actor=? ORDER BY o.occurred DESC LIMIT 256');
 const inGroup=db.prepare('SELECT count(*) n,sum(c.own) own'+fromVisible+feature+visible+"AND o.scope=? AND o.kind='message'");
 const topics=db.prepare('SELECT e.label,min(o.occurred) AS first'+fromVisible+' JOIN edges e USING(seq) JOIN link_match l USING(seq,label) '+visible+
  "AND l.strength>0 AND o.kind='meeting' GROUP BY e.label ORDER BY max(o.occurred) DESC LIMIT 500");
 const labels=topics.all(feed.id,Math.max(start(feed,now),now-60*86400000),now)
  .map(row=>({key:entityKey(String(row.label)),first:Number(row.first)})).filter(({key})=>key.length>=3&&!incidentalSubject(key));
 return (q:CommunicationQuery):CommunicationContext=>{
  const until=Math.min(q.at,now);
  const scope=q.group?digest([feed.account,'group',q.group]):undefined;
  const args=[feed.id,start(feed,now),until];
  const rows=q.peerKey?byPeer.all(...args,q.peerKey):[];
  const contacts=rows.filter(r=>r.role!=='calendar');
  const outgoing=contacts.filter(r=>r.role==='reply_out'||r.role==='mention_out').length;
  const meetings=rows.length-contacts.length;
  const group=scope?inGroup.get(...args,scope):undefined;
  const n=Number(group?.n??0),share=n>=10?Number(group?.own)/n:undefined;
  const text=entityKey(q.text);
  return {profile,exchanges:contacts.length,outgoing,meetings,inGroup:!!scope&&contacts.some(r=>r.scope===scope),
   sharedTopic:labels.some(({key,first})=>first<until&&text.includes(key)&&!!exactMentionSpan(q.text,key)),
   senderFrequency:contacts.length===0?0:contacts.length<5?1:contacts.length<20?2:contacts.length<80?3:4,
   groupShare:share===undefined?0:share===0?1:share<=.02?2:share<=.05?3:share<=.10?4:5};
 };
}
