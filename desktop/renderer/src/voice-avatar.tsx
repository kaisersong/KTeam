import {useEffect,useRef,type PointerEvent} from 'react';
import {VoicePresence} from './voice-presence';

// Pointer capture keeps the gesture attached while the native window moves.
// The main process reads the cursor itself. No coordinates cross the bridge.
export function VoiceAvatar({expand}:{expand:()=>void}){
 const pointer=useRef<{id:number;x:number;y:number} | undefined>(undefined);
 const moved=useRef(false);
 function move(action:'start'|'drag'|'end'){
  void window.pointAssist.move(action).catch(()=>{});
 }
 function end(event:PointerEvent<HTMLButtonElement>){
  if(pointer.current?.id!==event.pointerId)return;
  pointer.current=undefined;
  move('end');
 }
 return <div className="voice-avatar-shell">
  <button type="button" className="voice-avatar" aria-label="展开小K语音浮窗" aria-expanded={false}
   onPointerDown={event=>{
    if(!event.isPrimary||event.button!==0)return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointer.current={id:event.pointerId,x:event.screenX,y:event.screenY};
    moved.current=false;
    move('start');
   }}
   onPointerMove={event=>{
    const start=pointer.current;
    if(!start||start.id!==event.pointerId)return;
    if(!moved.current&&Math.hypot(event.screenX-start.x,event.screenY-start.y)<4)return;
    moved.current=true;
    move('drag');
   }}
   onPointerUp={end} onLostPointerCapture={end} onPointerCancel={end}
   onClick={event=>{if(!event.detail||!moved.current)expand();}}>
   <VoicePresence phase="idle"/>
  </button>
 </div>;
}

// An abandoned launcher can tuck itself away. An active microphone, a
// permission prompt or a selected transcript must never disappear on a timer.
export function useIdleFold(idle:boolean,fold?:(small:boolean)=>void){
 const timer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
 const clear=()=>clearTimeout(timer.current);
 useEffect(()=>clear,[idle,fold]);
 return {
  onPointerEnter:clear,onFocus:clear,
  onPointerLeave:()=>{
   clear();
   if(idle&&fold)timer.current=setTimeout(()=>{
    if(window.getSelection()?.isCollapsed!==false)fold(true);
   },4500);
  },
 };
}
