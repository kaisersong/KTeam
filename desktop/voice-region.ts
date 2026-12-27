import {remoteClockTicked,remoteTextMoved} from './voice-passive-text.js';
import {isDeepStrictEqual} from 'node:util';
import {createHash} from 'node:crypto';
import {setTimeout as pause} from 'node:timers/promises';
import {canVerifyLocally,describeAction,disclosureControl,focusSite,localGuideTarget,quickNavigationTarget,remoteCounterChanged,sameFocusSite,samePanelLauncher,webPanelTarget,type VoiceAction,type VoiceSurface} from './voice-controls.js';

// Geometry and digests are never serialized to the planner.
type Frame={width:number;height:number;png:Buffer};
type Region={digest:string;geometry:string;band?:string;crop:{left:number;top:number;width:number;height:number}};
const fingerprints=new WeakMap<VoiceSurface,Map<number,Region>>();
// A background toolbar can stop for several display ticks midway through
// repainting. Track only the reversible direct children, never AX tokens.
const backgroundBars=new WeakMap<VoiceSurface,ReadonlySet<number>>();
const backgroundDocuments=new WeakMap<VoiceSurface,ReadonlyMap<number,string>>();
export function recordBackgroundToolbar(surface:VoiceSurface,ids?:ReadonlySet<number>,documents?:ReadonlyMap<number,string>){
 if(documents?.size)backgroundDocuments.set(surface,documents);
 else backgroundDocuments.delete(surface);
 if(ids?.size)backgroundBars.set(surface,ids);
 else backgroundBars.delete(surface);
}

export async function recordControlRegions(surface:VoiceSurface,frame:Frame,
 window:{width:number;height:number},signal:AbortSignal,prior?:VoiceSurface){
 const {width,height,png}=frame;
 if(signal.aborted||!(width>0&&height>0&&window.width>0&&window.height>0))return;
 const regions=surface.controls.flatMap(({id,role,label,actions})=>{
  const box=localGuideTarget(surface,{id});
  if(!box)return [];
  if(actions.includes('focus')){
   if(!focusSite(surface,{action:'focus',id}))return [];
  }else{
   if(!['AXButton','AXRadioButton'].includes(role)||surface.controls.some(c=>c.id!==id&&c.label===label))return [];
   const click={action:'click',id} as const;
   if(!canVerifyLocally(surface,click)||!describeAction(surface,click).confirm)return [];
  }
  // Include borders and neighbouring pixels, rounding outwards in backing pixels.
  const padX=8/window.width,padY=8/window.height;
  const left=Math.max(0,Math.floor((box.x-padX)*width));
  const top=Math.max(0,Math.floor((box.y-padY)*height));
  const right=Math.min(width,Math.ceil((box.x+box.w+padX)*width));
  const bottom=Math.min(height,Math.ceil((box.y+box.h+padY)*height));
  if(box.w*width<4||box.h*height<4||left>=right||top>=bottom)return [];
  const geometry=JSON.stringify([width,height,box,left,top,right,bottom]);
  const toolbar=role==='AXButton'&&quickNavigationTarget(surface,{action:'click',id});
  return [{id,geometry,left,top,right,bottom,toolbar}];
 });
 if(!regions.length)return;
 // The new tree still supplies visibility and unique tokens. Reuse only
 // hashes of the very same pixels at the very same verified locations.
 const saved=prior&&prior.revision===surface.revision?fingerprints.get(prior):undefined;
 if(saved&&saved.size===regions.length&&regions.every(r=>saved.get(r.id)?.geometry===r.geometry)){
  fingerprints.set(surface,saved);
  return;
 }
 const {default:sharp}=await import('sharp');
 const raw=await sharp(png,{limitInputPixels:width*height,failOn:'error'}).raw().toBuffer({resolveWithObject:true});
 const {data,info}=raw;
 try{
  if(signal.aborted||info.width!==width||info.height!==height||info.channels!==3)return;
  const parts=new Map<number,Region>();
  for(const {id,geometry,left,top,right,bottom,toolbar} of regions){
   const digest=createHash('sha256').update(geometry);
   for(let y=top;y<bottom;y++)digest.update(data.subarray((y*width+left)*3,(y*width+right)*3));
   // A reversible toolbar row may stay completely unchanged while a
   // remote part of the document animates. Include the whole width and
   // one adjacent row on either side. This is never an approval token.
   const span=bottom-top;
   const band=toolbar?createHash('sha256').update(geometry)
    .update(data.subarray(Math.max(0,top-span)*width*3,Math.min(height,bottom+span)*width*3))
    .digest('hex'):undefined;
   parts.set(id,{digest:digest.digest('hex'),geometry,band,crop:{left,top,width:right-left,height:bottom-top}});
  }
  fingerprints.set(surface,parts);
 }finally{data.fill(0);}
}

// Only an unselected, uniquely bound choice with an independently
// verifiable state can use the read-only settling path.
function boundChoice(surface:VoiceSurface,action:VoiceAction){
 return action.action==='click'&&!!fingerprints.get(surface)?.has(action.id)&&
  surface.controls.some(c=>c.id===action.id&&c.role==='AXRadioButton')&&canVerifyLocally(surface,action);
}

function sameBinding(before:VoiceSurface,action:VoiceAction,current:VoiceSurface){
 if(action.action!=='click'||before.identity!==current.identity||before.axRevision!==current.axRevision)return false;
 const region=fingerprints.get(before)?.get(action.id);
 return !!region&&region.geometry===fingerprints.get(current)?.get(action.id)?.geometry;
}

export function canWaitForRepaint(before:VoiceSurface,action:VoiceAction,current:VoiceSurface){
 return sameBinding(before,action,current)&&
  (quickNavigationTarget(before,action)&&quickNavigationTarget(current,action)||
   boundChoice(before,action)&&boundChoice(current,action));
}

// After a first approval, an expanded/collapsed control may briefly
// repaint its highlight. This only permits waiting for the exact approved
// revision. It never transfers an approval to a different image.
export function canAwaitApprovedRevision(before:VoiceSurface,action:VoiceAction,current:VoiceSurface,renewed:boolean){
 return canWaitForRepaint(before,action,current)||
  !renewed&&sameBinding(before,action,current)&&disclosureControl(before,action)&&disclosureControl(current,action);
}

// This is a capture-source hint, not evidence that the next target
// belongs to this toolbar. Every new tree must establish that again.
export function backgroundToolbarButton(surface:VoiceSurface,action:VoiceAction){
 return action.action==='click'&&backgroundBars.get(surface)?.has(action.id)===true&&quickNavigationTarget(surface,action);
}

export function sameBackgroundToolbar(before:VoiceSurface,action:VoiceAction,current:VoiceSurface){
 return action.action==='click'&&!!backgroundBars.get(before)?.has(action.id)&&!!backgroundBars.get(current)?.has(action.id)&&
  sameBinding(before,action,current)&&isDeepStrictEqual(before.controls,current.controls)&&
  isDeepStrictEqual(before.fields,current.fields)&&quickNavigationTarget(before,action)&&quickNavigationTarget(current,action);
}

// A full-window document can repaint its collapsed button after a
// verified first action. No other web controls share this binding.
// This predicate permits gathering four new reads, never a press.
export function sameBackgroundInverse(before:VoiceSurface,action:VoiceAction,current:VoiceSurface){
 if(sameBackgroundToolbar(before,action,current))return true;
 if(action.action!=='click')return false;
 const key=backgroundDocuments.get(before)?.get(action.id);
 return !!key&&backgroundDocuments.get(current)?.get(action.id)===key&&
  sameBinding(before,action,current)&&isDeepStrictEqual(before.controls,current.controls)&&
  isDeepStrictEqual(before.fields,current.fields)&&quickNavigationTarget(before,action)&&quickNavigationTarget(current,action);
}

// A repaint elsewhere in the document does not reset a stable native
// toolbar. Match all accessibility state, the exact control crop, and
// the full-width strip including the adjacent rows. Web buttons do not
// have this structural boundary and still require the entire image.
export function sameInversePaint(previous:VoiceSurface,action:VoiceAction,current:VoiceSurface){
 if(action.action!=='click'||!sameBackgroundInverse(previous,action,current)||
    !sameControlRegion(previous,action,current))return false;
 if(previous.revision===current.revision)return true;
 if(!backgroundBars.get(previous)?.has(action.id)||!backgroundBars.get(current)?.has(action.id))return false;
 const band=fingerprints.get(previous)?.get(action.id)?.band;
 return !!band&&band===fingerprints.get(current)?.get(action.id)?.band;
}

// Called only for the inverse of an independently verified quick step.
// A background toolbar can finish painting after its AX state is settled.
// Collect a new planning basis here, never transfer a manual approval or
// an input token. The normal pre-dispatch checks still run on a fresh read.
export async function settleQuickInverse(before:VoiceSurface,action:VoiceAction,
 read:()=>Promise<VoiceSurface>,signal:AbortSignal,prior?:VoiceSurface):Promise<VoiceSurface>{
 signal.throwIfAborted();
 if(action.action!=='click'||!backgroundBars.get(before)?.has(action.id)||!quickNavigationTarget(before,action))return before;
 // Two successive receipt observations may already cover the first
 // two checks. Require a separate post-plan read even if both matched.
 const seen=new Set([before]);
 if(prior)seen.add(prior);
 const paired=prior&&prior!==before&&sameInversePaint(prior,action,before);
 // If the paint changed between adjacent, fresh native reads, only the
 // newer frame starts the streak. Still require two new samples after the
 // plan. A missing, aged or differently bound pair cannot seed a streak.
 const fresh=prior&&prior!==before&&sameBackgroundToolbar(prior,action,before);
 let previous=fresh?before:undefined,stable=paired?2:fresh?1:0;
 // Space the starts of independent samples. A complete read can
 // already span several display frames. Allow one last check only
 // when two samples agreed at the boundary, never on ongoing motion.
 const deadline=performance.now()+2400;
 let started=performance.now();
 for(let i=paired?1:0;i<5||i===5&&stable===2;i++){
  const wait=60-(performance.now()-started);
  if(i&&wait>0)await pause(Math.ceil(wait),undefined,{signal});
  signal.throwIfAborted();
  started=performance.now();
  if(started>=deadline)throw Error('assist_changed');
  const current=await read();
  signal.throwIfAborted();
  if(performance.now()>=deadline)throw Error('assist_changed');
  if(seen.has(current)||!sameBackgroundToolbar(before,action,current))throw Error('assist_changed');
  seen.add(current);
  stable=previous&&sameInversePaint(previous,action,current)?stable+1:1;
  if(stable===3)return current;
  previous=current;
 }
 throw Error('assist_changed');
}

// The first frame of a visual choice or reversible disclosure may be transient. Bind
// its first approval to the stable image. Never refresh an approval already
// granted, transfer a token, change the target, or issue input from here.
export async function choiceForConfirmation(plan:VoiceSurface,action:VoiceAction,
 read:()=>Promise<VoiceSurface>,signal:AbortSignal,visual=false){
 // A floating panel launcher may still be painting on the first local
 // plan. Settle it before asking, without changing a granted approval.
 const panel=webPanelTarget(plan,action);
 const eligible=(next:VoiceSurface)=>canWaitForRepaint(plan,action,next)||
  panel&&webPanelTarget(next,action)&&(sameBinding(plan,action,next)||sameControlRegion(plan,action,next))||
  visual&&sameBinding(plan,action,next)&&disclosureControl(plan,action)&&disclosureControl(next,action);
 if(!eligible(plan))return plan;
 const background=action.action==='click'&&quickNavigationTarget(plan,action)&&backgroundBars.get(plan)?.has(action.id);
 let repainted=false,stable=0;
 let previous=plan;
 for(let i=0;i<(repainted?5:3);i++){
  signal.throwIfAborted();
  const current=await read();
  signal.throwIfAborted();
  if(!eligible(current)){
   // Unrelated content may change before the user has seen a prompt.
   // For a uniquely bound launcher with unchanged surrounding pixels
   // collect a second complete view. A torn or moving tree cannot pass.
   if(!panel||visual||!samePanelLauncher(plan,action,current)||!canResampleNavigation(plan,action,current))break;
   if(i>0&&current.revision===previous.revision)return current;
   previous=current;
   continue;
  }
  // Only a changing background target pays for the additional read. Two
  // identical frames can still be an intermediate toolbar paint. Ask once
  // the new image has settled. Dispatch will independently recheck it.
  if(background&&action.action==='click'){
   if(!backgroundBars.get(current)?.has(action.id))break;
   if(!sameControlRegion(plan,action,current))repainted=true;
   if(repainted){
    stable=previous.revision===current.revision?stable+1:1;
    if(stable>=3)return current;
    previous=current;
    continue;
   }
  }
  // A visual plan can be older than the animation. Compare two post-plan
  // reads. A changed target must settle on two identical complete frames.
  // A floating launcher's appearance can still be transitioning when
  // the speech ends. Never count the live planning sample as a settled
  // still. Require the two prompt samples to agree on the target.
  if((!visual&&!panel||i>0)&&(current.revision===previous.revision||
    sameControlRegion(plan,action,current)&&sameControlRegion(previous,action,current)))return current;
  previous=current;
 }
 throw Error('assist_changed');
}

// A torn sample can justify another read, never a click. The new sample
// must pass the original approval checks, including the full AX revision
// when the image is identical.
export function canResampleNavigation(before:VoiceSurface,action:VoiceAction,current:VoiceSurface){
 if((action.action!=='click'&&action.action!=='focus')||before.identity!==current.identity)return false;
 const region=fingerprints.get(before)?.get(action.id);
 if(!region||region.digest!==fingerprints.get(current)?.get(action.id)?.digest||
    !isDeepStrictEqual(before.controls,current.controls)||!isDeepStrictEqual(before.fields,current.fields))return false;
 if(action.action==='focus')return sameFocusSite(before,action,current);
 return quickNavigationTarget(before,action)&&quickNavigationTarget(current,action)||
  webPanelTarget(before,action)&&webPanelTarget(current,action);
}

// Read-only eligibility for an unconfirmed, reversible local navigation.
// The whole strip, unique target, control list and every field must agree.
// A new stable full sample is still required before issuing a single click.
export function sameNavigationStrip(before:VoiceSurface,action:VoiceAction,current:VoiceSurface){
 if(action.action!=='click'||!canResampleNavigation(before,action,current)||
    !quickNavigationTarget(before,action)||!quickNavigationTarget(current,action))return false;
 const band=fingerprints.get(before)?.get(action.id)?.band;
 return !!band&&band===fingerprints.get(current)?.get(action.id)?.band;
}

export function sameControlRegion(before:VoiceSurface,action:VoiceAction,current:VoiceSurface){
 if((action.action!=='click'&&action.action!=='focus')||before.identity!==current.identity)return false;
 const a=fingerprints.get(before)?.get(action.id);
 if(!a||a.digest!==fingerprints.get(current)?.get(action.id)?.digest)return false;
 if(action.action==='focus')return before.axRevision===current.axRevision&&sameFocusSite(before,action,current);
 if(before.axRevision===current.axRevision||remoteCounterChanged(before,action.id,current))return true;
 if(webPanelTarget(before,action)&&webPanelTarget(current,action)&&remoteClockTicked(before,current))return true;
 const box=localGuideTarget(current,action);
 return !!box&&quickNavigationTarget(before,action)&&quickNavigationTarget(current,action)&&
  remoteTextMoved(before,current,box);
}


// Only for the final read while waiting for an already dispatched disclosure.
// A small, widespread colour fluctuation can prevent exact settling. Never
// use this comparison to approve, dispatch, or reuse a previous decision.
export async function disclosureSample(surface:VoiceSurface,id:number,frame:Frame,signal:AbortSignal){
 const region=fingerprints.get(surface)?.get(id);
 if(!region||signal.aborted||region.crop.width*region.crop.height*3>256*1024)return;
 const {geometry,crop,digest}=region;
 const pixels=async(source:Frame,expected:string)=>{
  const {default:sharp}=await import('sharp');
  const buf=await sharp(source.png,{limitInputPixels:source.width*source.height,failOn:'error'})
   .extract(crop).raw().toBuffer();
  if(!signal.aborted&&buf.length===crop.width*crop.height*3&&
     createHash('sha256').update(geometry).update(buf).digest('hex')===expected)return buf;
  buf.fill(0);
 };
 const prior=await pixels(frame,digest).catch(()=>undefined);
 if(!prior)return;
 let cleared=false;
 const clear=()=>{
  cleared=true;
  prior.fill(0);
  clearTimeout(timer);
  signal.removeEventListener('abort',clear);
 };
 const timer=setTimeout(clear,1350);
 signal.addEventListener('abort',clear,{once:true});
 if(signal.aborted){clear();return;}
 return {clear,async stable(next:VoiceSurface,target:number,latest:Frame){
  const current=fingerprints.get(next)?.get(target);
  if(cleared||target!==id||next.identity!==surface.identity||next.axRevision!==surface.axRevision||
     current?.geometry!==geometry)return false;
  const data=await pixels(latest,current.digest).catch(()=>undefined);
  if(!data)return false;
  try{
   if(cleared)return false;
   let different=0,sum=0;
   for(let i=0;i<data.length;i+=3){
    const delta=Math.max(Math.abs(data[i]!-prior[i]!),Math.abs(data[i+1]!-prior[i+1]!),Math.abs(data[i+2]!-prior[i+2]!));
    if(delta>6)return false;
    if(delta){different++;sum+=delta;}
   }
   return different*4>=data.length/3&&sum<=different*1.5;
  }finally{data.fill(0);}
 }};
}
