import {createHash} from 'node:crypto';
import {dangerousVoiceControl} from '../src/protocol/voice-control.js';
import {spokenBody} from '../src/protocol/voice-utterance.js';
import {spokenControlNoun,spokenNavigation,navigationStep,type Navigation} from '../src/service/spoken-navigation.js';
import type {DraftFollowup} from './voice-delivery.js';
import {voicePickBox,type VoiceSurface} from './voice-controls.js';

// These records never contain AX tokens or pixels. Every accepted
// continuation requires a new host-bound final transcript.
export type Pick={kind:'pick';key:string;noun:string};
type Goal={kind:'draft';draft:DraftFollowup}|Pick;
type Pending={goal:Goal;key:string;sequence:number;expiry:number;accepted:boolean};
type Progress={key:string;plan:Navigation;done:number;expires:number};
export const resumeRequest=(s:string)=>/^(?:请)?(?:接着做|继续|继续刚才的(?:操作|任务)|从上一步继续|接着上一步继续)$/u.test(spokenBody(s));
export function ordinal(s:string){
 if(/[?？]/u.test(s))return;
 const digit=/^(?:选(?:择)?|就)?(?:第)?([1-9一二两三四五六七八九])(?:号|个|项|行)?(?:那个|这个)?$/u.exec(spokenBody(s).replace(/\s+/gu,''))?.[1];
 if(digit)return Number(digit)||'一二三四五六七八九'.indexOf(digit==='两'?'二':digit)+1;
}
export function pickNoun(text:string){
 const phrase=spokenControlNoun(text);
 if(!phrase||/聚焦|光标/u.test(phrase.verb))return;
 const noun=phrase.target.replace(/(?:按钮|按键|标签页|选项卡)$/u,'');
 if(!noun||dangerousVoiceControl.test(noun)||/(?:这个|那个|一个|上面|下面|第.+个|然后|接着)/u.test(noun))return;
 return noun;
}
export function pickOffer(surface:VoiceSurface,noun:string){
 const normal=(s:string)=>s.normalize('NFKC').replace(/\s+/gu,'').toLowerCase();
 const query=normal(noun);
 if(!query||dangerousVoiceControl.test(query))return;
 const candidates=surface.controls.filter(c=>c.actions.includes('click')&&normal(c.label).includes(query));
 if(candidates.length<2||candidates.length>9||candidates.filter(c=>normal(c.label)===query).length===1)return;
 const rows:{box:NonNullable<ReturnType<typeof voicePickBox>>;id:number;label:string;role:string}[]=[];
 for(const c of candidates){
  const box=voicePickBox(surface,c.id);
  if(!box||dangerousVoiceControl.test(c.label)||c.panelLauncher||!/^AX(?:Button|Tab|RadioButton|DisclosureTriangle|CheckBox)$/u.test(c.role))return;
  if(rows.some(r=>r.box.x<box.x+box.w&&r.box.x+r.box.w>box.x&&r.box.y<box.y+box.h&&r.box.y+r.box.h>box.y))return;
  rows.push({box,id:c.id,label:c.label,role:c.role});
 }
 rows.sort((a,b)=>a.box.y-b.box.y||a.box.x-b.box.x);
 const key=createHash('sha256').update(JSON.stringify([surface.identity,surface.axRevision,rows])).digest('hex');
 return {rows,key};
}
export class VoiceFollowup{
 private pending?:Pending;
 private epoch=0;
 private progress?:Progress;
 private timer?:NodeJS.Timeout;
 constructor(private now=()=>performance.now()){}
 get waiting(){return !!this.pending&&this.now()<this.pending.expiry;}
 bind(key?:string){
  if(key!==this.pending?.key)this.clear();
  if(key!==this.progress?.key)this.progress=undefined;
 }
 clear(){clearTimeout(this.timer);this.pending=undefined;}
 reset(){this.epoch++;this.clear();this.progress=undefined;}
 stage(goal:Goal,key:string,sequence:number){
  this.reset();
  this.pending={goal,key,sequence,expiry:this.now()+30000,accepted:false};
  this.timer=setTimeout(()=>this.clear(),30000).unref();
 }
 accept(sequence:number){
  if(this.pending?.sequence===sequence)this.pending.accepted=true;
 }
 take(key:string|undefined,sequence:number){
  const pending=this.pending;
  this.clear();
  if(pending?.accepted&&pending.sequence+1===sequence&&pending.key===key&&pending.expiry>this.now())return pending.goal;
 }
 begin(key:string,text:string,surface:VoiceSurface){
  this.epoch++;
  const plan=spokenNavigation(text,surface.controls);
  this.progress=plan&&!plan.notice&&plan.targets.length>1&&plan.targets.every(t=>!dangerousVoiceControl.test(t.label))?
   {plan,key,done:0,expires:this.now()+90000}:undefined;
 }
 // Drop the whole remainder before dispatch. An interruption can restore
 // it only if a matching, independent receipt has since been observed.
 dispatch(surface:VoiceSurface,id:number){
  const p=this.progress;
  this.progress=undefined;
  if(!p||this.now()>=p.expires)return;
  const epoch=++this.epoch;
  const expected=navigationStep(p.plan,p.done+1,surface.controls);
  if(expected.action!=='click'||expected.id!==id)return;
  return ()=>{
   if(epoch!==this.epoch)return;
   this.epoch++;
   if(p.done+1<p.plan.targets.length&&this.now()<p.expires)this.progress={...p,done:p.done+1};
  };
 }
 pause(){this.epoch++;this.clear();if(!this.progress?.done)this.progress=undefined;}
 resume(key:string|undefined){
  const p=this.progress;
  if(!p||!key||key!==p.key||!p.done||this.now()>=p.expires){this.reset();return;}
  return {plan:p.plan,done:p.done};
 }
}
