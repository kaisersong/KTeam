import type {DatabaseSync} from 'node:sqlite';
import {safeSourceText} from './extract.js';
import {intentKeys} from './episode.js';
import {exactMentionSpan,mentionSpan} from './mentions.js';
import {rankingHints} from './retrieval.js';
import type {Observation} from './types.js';
import type {Relation} from './relation-types.js';

// An optional local accelerator, not evidence. Versioned masks contain neither
// the words nor their order. A false positive can only trigger a verified read.
export const rankSchema=`
 CREATE TABLE IF NOT EXISTS source_rank(
  seq INTEGER PRIMARY KEY REFERENCES origins(seq) ON DELETE CASCADE,version TEXT NOT NULL,mask BLOB NOT NULL);
 CREATE TABLE IF NOT EXISTS link_match(
  seq INTEGER NOT NULL,label TEXT NOT NULL,strength INTEGER NOT NULL,PRIMARY KEY(seq,label),
  FOREIGN KEY(seq,label) REFERENCES edges(seq,label) ON DELETE CASCADE,
  FOREIGN KEY(seq) REFERENCES source_rank(seq) ON DELETE CASCADE) WITHOUT ROWID;
 CREATE INDEX IF NOT EXISTS edge_label ON edges(label,seq);
`;

export type Ranking={mask:Uint8Array;matches:Map<string,number>};
export const titleMatch=2;

function positions(word:number,salt:number,bits:number){
  const a=Math.imul(word^salt,0x9e3779b1);
  const b=Math.imul((word>>>16)^word^salt,0x85ebca6b);
  return [a>>>0,b>>>0,(a+b)>>>0, (a+2*b)>>>0].map(n=>n%bits);
}
const saltOf=(version:string)=>parseInt(version.slice(0,8),16)|0;
export function rankMatcher(mask:Uint8Array,version:string){
  const salt=saltOf(version);
  return (word:number)=>positions(word,salt,mask.length*8).every(n=>!!(mask[n>>3]!&(1<<(n&7))));
}

export function sourceRanking(row:Observation,links:Map<string,Relation>,version:string):Ranking|undefined{
  if(row.kind==='document'||!links.size)return;
  const text=safeSourceText(row.text,row.kind==='meeting');
  const keys=rankingHints(text);
  for(const key of intentKeys(text))keys.add(key);
  const mask=new Uint8Array(Math.min(8192,Math.max(48,keys.size*3)));
  const salt=saltOf(version);
  for(const key of keys)for(const n of positions(key,salt,mask.length*8))mask[n>>3]!|=1<<(n&7);
  const title=row.kind==='meeting'?text.split('\n',1)[0]!:'';
  const matches=new Map<string,number>();
  for(const [label,role] of links){
    // A folded plural or an independent version can help discovery during
    // extraction but on its own does not establish a relationship.
    const exact=(fragment:string)=>role==='mentions'?!!mentionSpan(fragment,label,true):!!exactMentionSpan(fragment,label);
    const strength=title&&exact(title)?titleMatch:exact(text)?1:0;
    matches.set(label,strength);
  }
  return {mask,matches};
}

export function rankWriter(db:DatabaseSync){
  const erase=db.prepare('DELETE FROM source_rank WHERE seq=?');
  const put=db.prepare('INSERT INTO source_rank VALUES(?,?,?)');
  const mark=db.prepare('INSERT INTO link_match VALUES(?,?,?)');
  return (seq:number,version:string,ranking?:Ranking)=>{
    erase.run(seq);
    if(!ranking)return;
    put.run(seq,version,ranking.mask);
    for(const [label,strength]of ranking.matches)mark.run(seq,label,strength);
  };
}

// For pre-index installations, learn from connector reads of existing,
// visible versions only. This does not create a source, an edge or a draft.
export function rankExisting(db:DatabaseSync,feed:string,records:Observation[]){
  const select=db.prepare(`SELECT o.seq,e.label,e.relation FROM origins o
    JOIN streams s USING(feed,scope) JOIN edges e USING(seq)
    LEFT JOIN source_rank r ON r.seq=o.seq AND r.version=o.version
    WHERE o.feed=? AND o.scope=? AND o.source=? AND o.kind=? AND o.occurred=? AND o.version=?
      AND s.hidden=0 AND o.removed=0 AND r.seq IS NULL`);
  const write=rankWriter(db);
  let indexed=0;
  for(const record of records){
    const {scope,sourceId,kind,occurredAt,version}=record;
    if(!version||kind==='document')continue;
    const rows=select.all(feed,scope,sourceId,kind,occurredAt,version);
    if(!rows.length)continue;
    const links=new Map(rows.map(row=>[String(row.label),row.relation as Relation]));
    write(Number(rows[0]!.seq),version,sourceRanking(record,links,version));
    indexed++;
  }
  return indexed;
}
