import {z} from 'zod';
import {digest} from './evidence.js';
import {extractLinks,type SourceItem} from './relation-extract.js';
import {invalid,type RelationStore} from './relation-store.js';

const id=z.string().trim().min(1).max(180).regex(/^[^\p{Cc}\p{Cf}]+$/u);
const fields={
  id,version:z.int().positive().describe('同一条记录递增的正整数版本'),
  kind:z.enum(['message','meeting','document']),
  occurredAt:z.int().positive().describe('发生时间，Unix 毫秒'),
};
export const ingestSchema=z.strictObject({
  records:z.array(z.union([
    z.strictObject({...fields,title:z.string().trim().min(1).max(80).optional(),text:z.string().trim().min(1).max(3000)}),
    z.strictObject({...fields,removed:z.literal(true)}),
  ])).min(1).max(30),
});
export function ingestSource(store:RelationStore,token:string,input:unknown,now:number){
  const feed=store.authorize(token);
  const parsed=ingestSchema.safeParse(input);
  if(!parsed.success||Buffer.byteLength(JSON.stringify(parsed.data))>15000)throw invalid();
  const keys=new Set<string>();
  const rows:SourceItem[]=parsed.data.records.map(record=>{
    if(record.occurredAt>now||keys.has(record.id))throw invalid();
    keys.add(record.id);
    const removed='removed' in record;
    const title=!removed?record.title:undefined;
    const text=removed?'':record.text;
    return {sourceId:digest([feed.id,record.id]),scope:feed.account,kind:record.kind,
      occurredAt:record.occurredAt,sequence:record.version,removed,title,
      text:title&&record.kind==='meeting'?title+'\n'+text:text};
  });
  const items=extractLinks(rows,store.labels(feed.id));
  const receipt=store.apply(feed,[{scope:feed.account,calendar:false,from:0,through:now,checked:now,marker:'',items,reconcile:false}]);
  store.finish(feed,now,now,null,0);
  return {...receipt,accepted:items.length};
}
