import {randomBytes,randomUUID} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {chmodSync,existsSync,lstatSync} from 'node:fs';
import {KTeamError} from '../errors.js';
import {ensurePrivateRoot} from '../service/config.js';
import {digest} from './evidence.js';
import {entityKey} from './mentions.js';
import {sourceNames,type FeedStatus,type FeedType,type PullSource,type RelationSnapshot,type SyncIssue,type Relation} from './relation-types.js';
import type {IndexedItem} from './relation-extract.js';
import {rankExisting,rankSchema,rankWriter} from './relation-rank.js';
import type {Observation} from './types.js';
import {cloudReader} from './yunzhijia.js';
import type {Group} from './relation-source.js';
import {communicationSchema,communicationWriter} from './communication.js';
import {networkSchema,networkSnapshot,writeNetwork} from './relation-network.js';

export const relationFile='ontology-relations.sqlite';
export const invalid=()=>new KTeamError('ontology_invalid_input',400);
export const changed=()=>new KTeamError('ontology_revision_conflict',409);
export const denied=()=>new KTeamError('ontology_access_denied',403);
export type Feed={id:string;provider:FeedType;label:string;account:string;enabled:number;revision:number;generation:number;
  start:number;through:number;last:number;next:number;issue:SyncIssue|null};
export type Cursor={scope:string;through:number;checked:number;marker:string;hidden:number};
export type Update={scope:string;calendar:boolean;from:number;through:number;checked:number;marker:string;items:IndexedItem[];reconcile:boolean};

const schema=`
 PRAGMA foreign_keys=ON;
 PRAGMA busy_timeout=3000;
 CREATE TABLE IF NOT EXISTS feeds(
  id TEXT PRIMARY KEY,provider TEXT NOT NULL,label TEXT NOT NULL,account TEXT NOT NULL,enabled INTEGER NOT NULL,
  revision INTEGER NOT NULL,generation INTEGER NOT NULL,start INTEGER NOT NULL,through INTEGER NOT NULL,
  last INTEGER NOT NULL,next INTEGER NOT NULL,issue TEXT,token TEXT UNIQUE,revoked INTEGER);
 CREATE UNIQUE INDEX IF NOT EXISTS one_feed ON feeds(provider) WHERE provider!='mcp';
 CREATE TABLE IF NOT EXISTS baselines(feed TEXT PRIMARY KEY REFERENCES feeds(id),cut INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS streams(
  feed TEXT NOT NULL REFERENCES feeds(id),scope TEXT NOT NULL,calendar INTEGER NOT NULL,through INTEGER NOT NULL,
  checked INTEGER NOT NULL,marker TEXT NOT NULL,hidden INTEGER NOT NULL,PRIMARY KEY(feed,scope));
 CREATE TABLE IF NOT EXISTS stream_names(
  feed TEXT NOT NULL,scope TEXT NOT NULL,name TEXT NOT NULL,PRIMARY KEY(feed,scope),
  FOREIGN KEY(feed,scope) REFERENCES streams(feed,scope) ON DELETE CASCADE);
 CREATE TABLE IF NOT EXISTS origins(
  seq INTEGER PRIMARY KEY,feed TEXT NOT NULL,scope TEXT NOT NULL,source TEXT NOT NULL,kind TEXT NOT NULL,
  occurred INTEGER NOT NULL,version TEXT NOT NULL,sequence INTEGER NOT NULL,removed INTEGER NOT NULL,
  UNIQUE(feed,source),FOREIGN KEY(feed,scope) REFERENCES streams(feed,scope));
 CREATE INDEX IF NOT EXISTS origin_time ON origins(feed,scope,occurred);
 CREATE TABLE IF NOT EXISTS edges(
  seq INTEGER NOT NULL REFERENCES origins(seq) ON DELETE CASCADE,label TEXT NOT NULL,relation TEXT NOT NULL,
  PRIMARY KEY(seq,label)) WITHOUT ROWID;
 CREATE TABLE IF NOT EXISTS changes(
  seq INTEGER PRIMARY KEY,feed TEXT NOT NULL REFERENCES feeds(id),action TEXT NOT NULL,at INTEGER NOT NULL,affected INTEGER NOT NULL);
 ${networkSchema}
 ${communicationSchema}
 ${rankSchema}
`;

// Private projection owned by the authenticated host. No body, URL, external
// principal, vendor locator or tool capability is part of the graph.
export class RelationStore{
  readonly db:DatabaseSync;
  // A page number can shorten the next lookup. It cannot prove membership.
  private readonly groupPages=new Map<string,Map<string,number>>();
  constructor(root:string){
    ensurePrivateRoot(root);
    const file=join(root,relationFile);
    if(existsSync(file)){
      const stat=lstatSync(file);
      if(!stat.isFile()||stat.nlink!==1)throw denied();
    }
    this.db=new DatabaseSync(file);
    try{
      if(process.platform!=='win32')chmodSync(file,0o600);
      this.db.exec(schema);
    }catch(e){this.close();throw e;}
  }
  close(){this.groupPages.clear();this.db.close();}
  groupPage(feed:Feed,scope:string){return this.groupPages.get(feed.id)?.get(scope);}
  transaction<T>(work:()=>T){
    this.db.exec('BEGIN IMMEDIATE');
    try{const result=work();this.db.exec('COMMIT');return result;}
    catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  feeds(){return this.db.prepare('SELECT * FROM feeds WHERE revoked IS NULL ORDER BY rowid').all() as unknown as Feed[];}
  byId(id:string){const feed=this.feeds().find(f=>f.id===id);if(!feed)throw denied();return feed;}
  incrementalStart(feed:Feed){
    const row=this.db.prepare('SELECT cut FROM baselines WHERE feed=?').get(feed.id);
    return row?Number(row.cut)+1:feed.start;
  }
  private log(id:string,action:string,at:number,n=0){
    this.db.prepare('INSERT INTO changes(feed,action,at,affected) VALUES(?,?,?,?)').run(id,action,at,n);
  }
  add(provider:PullSource,account:string,start:number,at:number){
    const existing=this.feeds().find(f=>f.provider===provider);
    if(existing)throw changed();
    const id=randomUUID();
    this.db.prepare('INSERT INTO feeds VALUES(?,?,?,?,1,1,1,?,?,0,0,NULL,NULL,NULL)').run(id,provider,sourceNames[provider],account,start,start);
    this.log(id,'enable',at);
    return this.byId(id);
  }
  control(id:string,revision:number,action:'enable'|'pause'|'revoke',at:number){
    this.transaction(()=>{
      const feed=this.byId(id);
      if(feed.revision!==revision)throw changed();
      if(action==='revoke'){
        if(feed.provider!=='mcp')throw denied();
        this.db.prepare('UPDATE feeds SET revoked=?,enabled=0,token=NULL,revision=revision+1 WHERE id=?').run(at,id);
      }else{
        if(feed.provider==='mcp')throw denied();
        this.db.prepare('UPDATE feeds SET enabled=?,revision=revision+1,next=0,issue=NULL WHERE id=?').run(Number(action==='enable'),id);
      }
      this.log(id,action,at);
    });
    this.groupPages.delete(id);
  }
  grant(label:string,at:number){
    if(!label||label.length>48||/[\p{Cc}\p{Cf}\p{Cs}<>]/u.test(label))throw invalid();
    return this.transaction(()=>{
      if(this.feeds().some(f=>f.label===label))throw changed();
      const id=randomUUID(),token=randomBytes(32).toString('hex');
      this.db.prepare("INSERT INTO feeds VALUES(?,'mcp',?,?,1,1,1,?,?,0,0,NULL,?,NULL)").run(id,label,digest(id),at,at,digest(token));
      this.log(id,'grant',at);
      return {id,revision:1,token};
    });
  }
  authorize(token:string){
    const row=this.db.prepare("SELECT id FROM feeds WHERE token=? AND provider='mcp' AND enabled=1 AND revoked IS NULL").get(digest(token));
    if(!row)throw denied();
    return this.byId(String(row.id));
  }
  check(feed:Feed){
    const current=this.byId(feed.id);
    if(!current.enabled||current.revision!==feed.revision||current.account!==feed.account)throw changed();
  }
  cursors(id:string){
    const rows=this.db.prepare('SELECT scope,through,checked,marker,hidden FROM streams WHERE feed=?').all(id) as unknown as Cursor[];
    return new Map(rows.map(s=>[s.scope,s]));
  }
  // A provider or external writer can learn nothing about another feed's vocabulary.
  labels(feed:string){
    const rows=this.db.prepare(`SELECT DISTINCT e.label FROM edges e JOIN origins o USING(seq)
     JOIN streams s USING(feed,scope) LEFT JOIN link_match m USING(seq,label)
     WHERE feed=? AND s.hidden=0 AND o.removed=0 AND coalesce(m.strength,1)>0`).all(feed);
    return new Map(rows.map(r=>[entityKey(String(r.label)),String(r.label)]));
  }
  indexExisting(feed:Feed,records:Observation[]){
    return this.transaction(()=>{
      this.check(feed);
      if(feed.provider==='mcp')throw denied();
      const n=rankExisting(this.db,feed.id,records);
      if(n)this.db.prepare('UPDATE feeds SET generation=generation+1 WHERE id=?').run(feed.id);
      return n;
    });
  }
  hide(feed:Feed,scopes:string[],now:number){
    if(!scopes.length)return;
    this.transaction(()=>{
      this.check(feed);
      const sql=this.db.prepare(`INSERT INTO streams VALUES(?,?,?,?,?, '',1) ON CONFLICT(feed,scope)
        DO UPDATE SET hidden=1,checked=excluded.checked WHERE hidden=0`);
      let n=0;
      const calendar=digest([feed.account,'calendar']);
      for(const scope of scopes)n+=Number(sql.run(feed.id,scope,Number(scope===calendar),feed.start,now).changes);
      if(n){
        this.db.prepare('DELETE FROM stream_names WHERE feed=? AND scope IN (SELECT scope FROM streams WHERE feed=? AND hidden=1)').run(feed.id,feed.id);
        this.db.prepare('UPDATE feeds SET generation=generation+1 WHERE id=?').run(feed.id);
        this.log(feed.id,'hidden',now,n);
      }
    });
    for(const scope of scopes)this.groupPages.get(feed.id)?.delete(scope);
  }
  // Keep a display caption only for scopes with visible graph links. Do not
  // copy the connector directory or expose a stable group identifier.
  nameGroups(feed:Feed,groups:Group[],at:number){
    if(!groups.length)return;
    const pages=new Map<string,number>();
    this.transaction(()=>{
      this.check(feed);
      const linked=new Set(this.db.prepare(`SELECT s.scope FROM streams s WHERE feed=? AND hidden=0 AND calendar=0
        AND EXISTS(SELECT 1 FROM origins o WHERE o.feed=s.feed AND o.scope=s.scope AND o.removed=0
          AND (EXISTS(SELECT 1 FROM edges WHERE seq=o.seq) OR EXISTS(SELECT 1 FROM interactions WHERE seq=o.seq)))`).all(feed.id).map(s=>s.scope));
      const save=this.db.prepare(`INSERT INTO stream_names VALUES(?,?,?)
        ON CONFLICT(feed,scope) DO UPDATE SET name=excluded.name WHERE name<>excluded.name`);
      const erase=this.db.prepare('DELETE FROM stream_names WHERE feed=? AND scope=?');
      let n=0;
      for(const {scope,id,name,page}of groups){
        if(linked.has(scope)&&page&&feed.provider==='yzj')pages.set(scope,page);
        const label=cloudReader.excerpt(name,128);
        if(linked.has(scope)&&label&&label!==id&&!/[\p{Cs}<>]/u.test(label)&&label!=='…'){
          n+=Number(save.run(feed.id,scope,label).changes);
        }else n+=Number(erase.run(feed.id,scope).changes);
      }
      if(n){
        this.db.prepare('UPDATE feeds SET generation=generation+1 WHERE id=?').run(feed.id);
        this.log(feed.id,'group_names',at,n);
      }
    });
    this.groupPages.set(feed.id,pages);
  }
  apply(feed:Feed,changes:Update[]){
    return this.transaction(()=>{
      this.check(feed);
      const cursor=this.db.prepare(`INSERT INTO streams VALUES(?,?,?,?,?,?,0)
        ON CONFLICT(feed,scope) DO UPDATE SET through=excluded.through,checked=excluded.checked,marker=excluded.marker,hidden=0
        WHERE excluded.through>=streams.through`);
      const upsert=this.db.prepare(`INSERT INTO origins(feed,scope,source,kind,occurred,version,sequence,removed) VALUES(?,?,?,?,?,?,?,?)
        ON CONFLICT(feed,source) DO UPDATE SET occurred=excluded.occurred,version=excluded.version,sequence=excluded.sequence,removed=excluded.removed
        RETURNING seq`);
      const prior=this.db.prepare('SELECT seq,kind,version,sequence,removed,scope FROM origins WHERE feed=? AND source=?');
      const erase=this.db.prepare('DELETE FROM edges WHERE seq=?'),put=this.db.prepare('INSERT INTO edges VALUES(?,?,?)');
      const remove=this.db.prepare('DELETE FROM origins WHERE seq=?');
      const network=writeNetwork(this.db);
      const features=communicationWriter(this.db);
      const rank=rankWriter(this.db);
      const wasHidden=this.db.prepare('SELECT hidden FROM streams WHERE feed=? AND scope=?');
      let affected=0,duplicates=0,restored=false;
      for(const change of changes){
        const {scope,from,through,marker,checked,calendar,items}=change;
        if(wasHidden.get(feed.id,scope)?.hidden)restored=true;
        if(!cursor.run(feed.id,scope,Number(calendar),through,checked,marker).changes)throw changed();
        if(change.reconcile){
          const keep=new Set(items.map(row=>row.sourceId));
          const present=this.db.prepare('SELECT seq,source FROM origins WHERE feed=? AND scope=? AND occurred>=? AND occurred<=?').all(feed.id,scope,from,through);
          for(const row of present)if(!keep.has(String(row.source))){remove.run(row.seq!);affected++;}
        }
        for(const item of items){
          const row=prior.get(feed.id,item.sourceId);
          if(row){
            if(row.scope!==scope||row.kind!==item.kind||Number(row.sequence)>item.sequence)throw changed();
            if(row.version===item.version&&row.sequence===item.sequence&&row.removed===Number(item.removed)){
              // Participant changes do not necessarily change a calendar title.
              const featureChange=feed.provider==='yzj'&&item.kind==='message'&&!item.removed&&item.communication&&features(Number(row.seq),item.version,item.communication);
              const peerChange=feed.provider==='yzj'&&item.people&&network(Number(row.seq),item.kind,item.people);
              if(featureChange||peerChange)affected++;
              else duplicates++;
              continue;
            }
            if(item.sequence&&item.sequence===row.sequence)throw changed();
          }
          const seq=upsert.get(feed.id,scope,item.sourceId,item.kind,item.at,item.version,item.sequence,Number(item.removed))!.seq!;
          erase.run(seq);
          if(feed.provider==='yzj'&&item.kind==='message')features(Number(seq),item.version,item.removed?undefined:item.communication);
          if(feed.provider==='yzj')network(Number(seq),item.kind,item.removed?[]:item.people??[]);
          if(!item.removed)for(const [label,relation]of item.links)put.run(seq,label,relation);
          if(feed.provider!=='mcp')rank(Number(seq),item.version,item.removed?undefined:item.ranking);
          affected++;
        }
      }
      if(affected||restored){
        this.db.prepare('UPDATE feeds SET generation=generation+1 WHERE id=?').run(feed.id);
        this.log(feed.id,'update',changes.at(-1)!.checked,affected);
      }
      return {affected,duplicates};
    });
  }
  finish(feed:Feed,now:number,through:number,issue:SyncIssue|null,next:number){
    this.transaction(()=>{
      this.check(feed);
      this.db.prepare('UPDATE feeds SET last=?,through=max(through,?),issue=?,next=? WHERE id=?').run(now,through,issue,next,feed.id);
      this.log(feed.id,issue??'synced',now);
    });
  }
  status(f:Feed,running=false):FeedStatus{
    const {id,provider,label,revision,start:from,last,through,next}=f;
    const status:FeedStatus={id,provider,label,revision,enabled:!!f.enabled,from,last,through,next,running,
      groups:0,blocked:0,messages:0,meetings:0,documents:0,...f.issue?{issue:f.issue}:{}};
    const values=this.db.prepare('SELECT hidden,count(*) AS n FROM streams WHERE feed=? AND calendar=0 GROUP BY hidden').all(id);
    if(provider!=='mcp')for(const row of values)status[row.hidden?'blocked':'groups']=Number(row.n);
    for(const row of this.db.prepare(`SELECT kind,count(*) AS n FROM origins JOIN streams USING(feed,scope)
      WHERE feed=? AND hidden=0 AND removed=0 GROUP BY kind`).all(id)){
      status[row.kind==='message'?'messages':row.kind==='meeting'?'meetings':'documents']=Number(row.n);
    }
    return status;
  }
  snapshot(feeds:Feed[],owner?:string){
    const result:RelationSnapshot={topics:[],sources:[],links:[]};
    const names=new Map<string,number>(),groups=new Map<string,number>();
    const select=this.db.prepare(`SELECT o.seq,o.kind,o.occurred,e.label,e.relation,g.name,g.scope AS group_scope FROM origins o JOIN streams s USING(feed,scope)
      LEFT JOIN edges e ON e.seq=o.seq AND NOT EXISTS(
        SELECT 1 FROM link_match m WHERE m.seq=e.seq AND m.label=e.label AND m.strength=0)
      LEFT JOIN stream_names g USING(feed,scope)
      WHERE o.feed=? AND s.hidden=0 AND o.removed=0
        AND (e.label IS NOT NULL OR (?=1 AND EXISTS(SELECT 1 FROM interactions WHERE seq=o.seq))) ORDER BY o.seq,e.label`);
    for(const feed of feeds){
      let prior=0;
      const people=feed.provider==='yzj'&&owner;
      const indexes=new Map<number,number>();
      for(const row of select.iterate(feed.id,people?1:0)){
        if(row.seq!==prior){
          prior=Number(row.seq);
          const ref=(row.kind==='meeting'?'H':row.kind==='message'?'G':'F')+prior;
          const source:RelationSnapshot['sources'][number]=[ref,Number(row.occurred),feed.provider==='mcp'?'MCP · '+feed.label:feed.label];
          if(row.kind==='message'&&typeof row.name==='string'){
            const key=feed.id+'/'+String(row.group_scope);
            if(!groups.has(key))groups.set(key,(result.groupNames??=[]).push(row.name)-1);
            source.push(groups.get(key)!);
          }
          if(people)indexes.set(prior,result.sources.length);
          result.sources.push(source);
        }
        if(row.label===null)continue;
        const label=String(row.label),key=entityKey(label);
        if(!names.has(key))names.set(key,result.topics.push(label)-1);
        result.links.push([names.get(key)!,result.sources.length-1,row.relation as Relation]);
      }
      if(people){
        const network=networkSnapshot(this.db,feed.id,people,indexes);
        if(network)result.network=network;
      }
    }
    return result;
  }
}
