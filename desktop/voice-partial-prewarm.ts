export const DEFAULT_PREWARM_TTL_MS=3000;
export const MAX_PREWARM_UTTERANCE_LENGTH=20;

export type PrewarmIntent=
 |{kind:'navigation';target:'sidebar'|'toolbar';action:'show'|'hide';canonical:string}
 |{kind:'switch_app';app:string;canonical:string};

export type PrewarmInvalidationReason=
 |'revised'
 |'negated'
 |'disallowed'
 |'expired'
 |'snapshot_changed'
 |'mismatch'
 |'stopped'
 |'consumed';

export type PrewarmReadOnlyResult<T=unknown>={
 snapshotId?:string;
 data?:T;
};

export type PrewarmEntry<T=unknown>={
 intent:PrewarmIntent;
 startedAt:number;
 snapshotId?:string;
 readonly:true;
 data?:T;
};

const NEGATION_OR_CANCEL_PATTERN=
 /(?:不要|别|不用|先不|算了|不是|取消|停止|停下|等等|慢着|换个|不对|别点|don't|do not|never\s*mind|cancel|stop|wait|\bno\b)/iu;

const SIDE_EFFECT_OR_WRITE_PATTERN=
 /(?:发送|发出去|删除|删掉|清空|移除|关闭|退出|保存|提交|确认|同意|允许|批准|支付|付款|下单|购买|转账|输入|打字|写入|填写|修改|编辑|粘贴|剪切|回复|转发|发布|上传|下载|send|delete|remove|clear|close|quit|save|submit|confirm|approve|pay|buy|type|write|edit|paste|post|publish)/iu;

const SIDEBAR_SHOW=/^(?:帮我|请)?(?:展开|打开|显示)(?:左侧|右边|右侧)?(?:侧边栏|侧栏|边栏)[。！!？?]*$/u;
const SIDEBAR_HIDE=/^(?:帮我|请)?(?:收起|隐藏|折叠)(?:左侧|右边|右侧)?(?:侧边栏|侧栏|边栏)[。！!？?]*$/u;
const TOOLBAR_SHOW=/^(?:帮我|请)?(?:展开|打开|显示)工具栏[。！!？?]*$/u;
const TOOLBAR_HIDE=/^(?:帮我|请)?(?:收起|隐藏|折叠)工具栏[。！!？?]*$/u;
const SWITCH_APP=/^(?:帮我|请)?(?:切换到|切到|切回|切换到应用|切到应用)\s*([\p{Script=Han}A-Za-z0-9._ -]{1,14})[。！!？?]*$/u;

function normalizeSpeech(raw:string){
 return raw.normalize('NFKC').trim().replace(/\s+/gu,' ');
}

/**
 * Strictly classify deterministic, side-effect-free, affirmative short commands
 * eligible for read-only prewarming during partial transcription.
 */
export function matchPrewarmWhitelist(raw:string):PrewarmIntent|undefined{
 const text=normalizeSpeech(raw);
 if(!text||text.length>MAX_PREWARM_UTTERANCE_LENGTH)return undefined;
 if(NEGATION_OR_CANCEL_PATTERN.test(text)||SIDE_EFFECT_OR_WRITE_PATTERN.test(text))return undefined;
 if(SIDEBAR_SHOW.test(text))return {kind:'navigation',target:'sidebar',action:'show',canonical:'nav:sidebar:show'};
 if(SIDEBAR_HIDE.test(text))return {kind:'navigation',target:'sidebar',action:'hide',canonical:'nav:sidebar:hide'};
 if(TOOLBAR_SHOW.test(text))return {kind:'navigation',target:'toolbar',action:'show',canonical:'nav:toolbar:show'};
 if(TOOLBAR_HIDE.test(text))return {kind:'navigation',target:'toolbar',action:'hide',canonical:'nav:toolbar:hide'};
 const appMatch=text.match(SWITCH_APP);
 if(appMatch){
  const app=appMatch[1]!.trim();
  if(!app||NEGATION_OR_CANCEL_PATTERN.test(app)||SIDE_EFFECT_OR_WRITE_PATTERN.test(app))return undefined;
  return {kind:'switch_app',app,canonical:`app:${app.toLowerCase()}`};
 }
 return undefined;
}

export function samePrewarmIntent(a:PrewarmIntent,b:PrewarmIntent):boolean{
 return a.canonical===b.canonical;
}

/**
 * Read-only prewarm controller for partial streaming transcripts.
 * Never performs clicks, focus changes, typing, sends, or any side effects;
 * prewarmed context is discarded on revision, negation, TTL expiry, snapshot drift, or stop.
 */
export class PartialTranscriptPrewarm<T=unknown>{
 private entry?:PrewarmEntry<T>;
 private epoch=0;
 private readonly ttlMs:number;
 private readonly now:()=>number;
 private readonly onInvalidate?:(reason:PrewarmInvalidationReason)=>void;

 constructor(
  private readonly prepareReadOnly:(intent:PrewarmIntent)=>Promise<PrewarmReadOnlyResult<T>|void>|PrewarmReadOnlyResult<T>|void,
  options?:{ttlMs?:number;now?:()=>number;onInvalidate?:(reason:PrewarmInvalidationReason)=>void}
 ){
  this.ttlMs=options?.ttlMs??DEFAULT_PREWARM_TTL_MS;
  this.now=options?.now??(()=>Date.now());
  this.onInvalidate=options?.onInvalidate;
 }

 get active():PrewarmEntry<T>|undefined{
  if(!this.entry)return undefined;
  if(this.now()-this.entry.startedAt>this.ttlMs){
   this.invalidate('expired');
   return undefined;
  }
  return this.entry;
 }

 /** Process a streaming partial transcript. Strictly read-only. */
 onPartial(partialText:string):boolean{
  const normalized=normalizeSpeech(partialText);
  if(!normalized)return false;
  if(NEGATION_OR_CANCEL_PATTERN.test(normalized)){
   if(this.entry)this.invalidate('negated');
   return false;
  }
  const intent=matchPrewarmWhitelist(normalized);
  if(!intent){
   if(this.entry)this.invalidate('disallowed');
   return false;
  }
  if(this.entry&&samePrewarmIntent(this.entry.intent,intent)&&this.now()-this.entry.startedAt<=this.ttlMs){
   return true;
  }
  if(this.entry)this.invalidate('revised');
  const ticket=++this.epoch;
  const startedAt=this.now();
  const entry:PrewarmEntry<T>={intent,startedAt,readonly:true};
  this.entry=entry;
  Promise.resolve().then(()=>this.prepareReadOnly(intent)).then(result=>{
    if(ticket!==this.epoch||this.entry!==entry)return;
    if(result){
     entry.snapshotId=result.snapshotId;
     entry.data=result.data;
    }
   })
   .catch(()=>{
    if(ticket===this.epoch&&this.entry===entry)this.invalidate('disallowed');
   });
  return true;
 }

 /**
  * Validate and consume the prewarmed read-only context once the final transcript settles.
  * Returns undefined (and invalidates) on any mismatch, negation, TTL expiry, or snapshot drift.
  */
 claim(finalText:string,currentSnapshotId?:string):PrewarmEntry<T>|undefined{
  const entry=this.entry;
  if(!entry)return undefined;
  const normalized=normalizeSpeech(finalText);
  if(NEGATION_OR_CANCEL_PATTERN.test(normalized)){
   this.invalidate('negated');
   return undefined;
  }
  if(this.now()-entry.startedAt>this.ttlMs){
   this.invalidate('expired');
   return undefined;
  }
  const finalIntent=matchPrewarmWhitelist(normalized);
  if(!finalIntent||!samePrewarmIntent(finalIntent,entry.intent)){
   this.invalidate('mismatch');
   return undefined;
  }
  if(currentSnapshotId!==undefined&&entry.snapshotId!==currentSnapshotId){
   this.invalidate('snapshot_changed');
   return undefined;
  }
  this.entry=undefined;
  this.epoch++;
  this.onInvalidate?.('consumed');
  return entry;
 }

 invalidate(reason:PrewarmInvalidationReason='stopped'){
  const had=!!this.entry;
  this.entry=undefined;
  this.epoch++;
  if(had)this.onInvalidate?.(reason);
 }
}
