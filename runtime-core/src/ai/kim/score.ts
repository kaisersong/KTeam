import {z} from 'zod/v3';
import {KIM_CATEGORIES,KIM_SCORES_SCHEMA} from './contracts.js';

// Signals are host-derived buckets. A tool or an IM payload cannot supply a raw principal.
export const KIM_SIGNALS=z.object({
  t_at_user:z.boolean(),t_reply_user:z.boolean(),t_from_user:z.boolean(),
  ctx_user_spoke:z.boolean(),ctx_at_user_any:z.boolean(),
  sender_freq_bucket:z.number().int().min(0).max(4),group_user_share_bucket:z.number().int().min(0).max(5),
}).strict();
export type KimSignals=z.infer<typeof KIM_SIGNALS>;

const p=z.number().finite().min(0).max(1);
const ordinal=z.object({'1':p,'2':p,'3':p,'4':p,'5':p}).strict();
const names=[...KIM_CATEGORIES,'unknown'] as const;
const v4=z.object({
  category:z.object(Object.fromEntries(names.map(k=>[k,p])) as Record<typeof names[number],typeof p>).strict(),
  category_top:z.enum(KIM_CATEGORIES),category_top_all:z.enum(names),unknown_prob:p,
  importance:z.number(),importance_dist:ordinal,urgency:z.number(),urgency_dist:ordinal,
  sentiment_intensity:z.number(),sentiment_intensity_dist:ordinal,
  sentiment:z.unknown(),sentiment_top:z.unknown(),needs_attention:p,has_todo:p,sig_used:z.unknown(),
}).strict().transform((item,ctx)=>{
  const {category,category_top:top,unknown_prob:unknown}=item;
  // Rounding at the service boundary can produce a tie. Never force an
  // abstention into a known class or expose the echoed signal dictionary.
  const best=Math.max(...Object.values(category));
  if(Math.abs(category.unknown-unknown)>.0002||
     Math.abs(Object.values(category).reduce((a,b)=>a+b,0)-1)>.01||
     category[item.category_top_all]<best-.0002){
    ctx.addIssue({code:z.ZodIssueCode.custom,message:'kim_category_uncertain'});
    return z.NEVER;
  }
  if(item.category_top_all==='unknown'||unknown>=1)return null;
  return {
    category:Object.fromEntries(KIM_CATEGORIES.map(k=>[k,Math.min(1,category[k]/(1-unknown))])),
    category_top:top,sentiment:item.sentiment,sentiment_top:item.sentiment_top,
    importance:{dist:Object.values(item.importance_dist),expected:item.importance},
    urgency:{dist:Object.values(item.urgency_dist),expected:item.urgency},
    intensity:{dist:Object.values(item.sentiment_intensity_dist),expected:item.sentiment_intensity},
    needs_attention:item.needs_attention,has_todo:item.has_todo,
  };
}).pipe(KIM_SCORES_SCHEMA.nullable());

export const kimBatchResponse=(variant?:string)=>z.object({
  results:z.array(variant==='v4'?v4:KIM_SCORES_SCHEMA).max(8),
}).strict();
