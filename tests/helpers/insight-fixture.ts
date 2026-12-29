import {DatabaseSync} from 'node:sqlite';
import type {TestContext} from 'node:test';
import {WorkInsights} from '../../src/service/insights/collector.js';

/** A fresh real aggregate store for adapter probes. No user configuration or history. */
export function insightFixture(t:TestContext){
 const db=new DatabaseSync(':memory:');
 const before=Date.now()-100;
 let enabled=false;
 const stats=new WorkInsights(db,()=>enabled?Date.now():before);
 stats.change({...stats.read('all'),action:'enable',confirmed:true});
 enabled=true;
 t.after(()=>{stats.close();db.close();});
 return stats;
}
