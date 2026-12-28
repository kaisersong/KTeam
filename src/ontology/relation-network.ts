import type {DatabaseSync} from 'node:sqlite';
import {KTeamError} from '../errors.js';
import type {Interaction,Network} from './relation-types.js';
import {personName,type Collaboration} from './relation-people.js';

export const networkSchema=`
 CREATE TABLE IF NOT EXISTS interactions(
   seq INTEGER NOT NULL REFERENCES origins(seq) ON DELETE CASCADE,
   actor TEXT NOT NULL,name TEXT NOT NULL,role TEXT NOT NULL,
   PRIMARY KEY(seq,actor)) WITHOUT ROWID;
`;

// These rows exist only as evidence about a particular source. No contact
// directory, membership list, message bodies or connector IDs are stored.
export function writeNetwork(db:DatabaseSync){
  const existing=db.prepare('SELECT actor,name,role FROM interactions WHERE seq=? ORDER BY actor');
  const clear=db.prepare('DELETE FROM interactions WHERE seq=?');
  const insert=db.prepare('INSERT INTO interactions VALUES(?,?,?,?)');
  return (seq:number,kind:string,peers:Collaboration[])=>{
    const sorted=peers.slice().sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0);
    const before=existing.all(seq);
    if(sorted.length===before.length&&sorted.every(({key,name,role},i)=>
      key===before[i]!.actor&&name===before[i]!.name&&role===before[i]!.role))return false;
    clear.run(seq);
    for(const {key,name,role} of sorted){
      if(!/^[0-9a-f]{64}$/.test(key)||personName(name)!==name||
        !(kind==='meeting'&&role==='calendar'||kind==='message'&&['reply_in','reply_out','mention_in','mention_out'].includes(role)))
        throw new KTeamError('ontology_invalid_input');
      insert.run(seq,key,name,role);
    }
    return true;
  };
}

export function networkSnapshot(db:DatabaseSync,feed:string,owner:string,sources:Map<number,number>):Network|undefined{
  const network:Network={owner,names:[],ties:[]};
  const slots=new Map<string,number>();
  // Choose the most recent visible identity spelling. Equal display names do
  // not merge, and the renderer only sees indices valid in this snapshot.
  const rows=db.prepare(`SELECT o.seq,i.actor,i.name,i.role FROM origins o JOIN streams s USING(feed,scope)
    JOIN interactions i USING(seq) WHERE o.feed=? AND s.hidden=0 AND o.removed=0
    ORDER BY o.occurred DESC,o.seq,i.actor`).iterate(feed);
  for(const row of rows){
    const source=sources.get(Number(row.seq));
    if(source===undefined)throw new KTeamError('ontology_revision_conflict',409);
    const key=String(row.actor);
    let slot=slots.get(key);
    if(slot===undefined){
      slot=network.names.push(String(row.name))-1;
      slots.set(key,slot);
    }
    network.ties.push([slot,source,row.role as Interaction]);
  }
  return network.ties.length?network:undefined;
}
