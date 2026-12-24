import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import type {BrowserWindow,MouseInputEvent} from 'electron';

type Gesture='approval'|'down'|'up';
export type CursorPoint={x:number;y:number};
export const MOUSE_MOVE_TAKEOVER_PX=16;
export type PanelBounds=(()=>{x:number;y:number;width:number;height:number}|undefined)&{
 monitor?:(send:(gesture:Gesture)=>void)=>()=>void;
 cursor?:()=>CursorPoint|undefined;
};

// Ignore tiny desk/sensor micro-jitter (<16px) while stopping immediately on
// intentional pointer movement, pausing while the user clicks the approval card.
export function createMouseMoveGuard(initial:CursorPoint,threshold=MOUSE_MOVE_TAKEOVER_PX){
 let anchor:CursorPoint={x:initial.x,y:initial.y};
 return {
  sample(point:CursorPoint|undefined,allowMove=false):boolean{
   if(!point||!Number.isFinite(point.x)||!Number.isFinite(point.y))return true;
   if(allowMove){anchor={x:point.x,y:point.y};return true;}
   return Math.hypot(point.x-anchor.x,point.y-anchor.y)<threshold;
  },
  reset(point:CursorPoint|undefined){
   if(point&&Number.isFinite(point.x)&&Number.isFinite(point.y))anchor={x:point.x,y:point.y};
  }
 };
}

// Only the host can witness a click on the live approval. By the time the
// renderer handles it, the approval row can already have disappeared.
export function voicePanelInput(window:BrowserWindow,current:()=>string|undefined,cursor?:()=>CursorPoint|undefined){
 let arm:((id:string)=>void)|undefined;
 const bounds=()=>window.isDestroyed()?undefined:window.getBounds();
 const panelBounds:PanelBounds=Object.assign(bounds,{monitor(send:(gesture:Gesture)=>void){
  const contents=window.webContents;
  let expected:string|undefined,down:{x:number;y:number}|undefined;
  const start=(id:string)=>{
   if(expected===id||id!==current())return;
   expected=id;down=undefined;send('approval');
  };
  const mouse=(_:unknown,event:MouseInputEvent)=>{
   if(!expected)return;
   const {x,y,type,button}=event;
   if(!down&&(type!=='mouseDown'||button!=='left'))return;
   const box=bounds();
   if(!box||!window.isVisible()||current()!==expected||!(x>=0&&x<box.width&&y>=0&&y<box.height)||
      type==='mouseLeave'||down&&Math.hypot(x-down.x,y-down.y)>4){
    expected=undefined;return;
   }
   if(button!=='left')return;
   if(type==='mouseDown'&&!down){
    down={x,y};send('down');
   }else if(type==='mouseUp'&&down){
    expected=undefined;send('up');
   }
  };
  arm=start;
  contents.on('before-mouse-event',mouse);
  return ()=>{
   if(arm===start)arm=undefined;
   contents.off('before-mouse-event',mouse);
  };
 },...(cursor?{cursor}:{})});
 return {panelBounds,approval:(id:string)=>arm?.(id)};
}

export type InputWatch={check:()=>Promise<void>;close:()=>void};

// One private pipe per utterance. The helper never sends keys, event data,
// coordinates or application names. A broken guard cannot authorize a step.
export function watchVoiceInput(helper:string,panel:PanelBounds|undefined,stop:()=>void):InputWatch{
 const child=spawn(helper,['--assist','takeover'],{stdio:['pipe','pipe','ignore']});
 const lines=createInterface({input:child.stdout});
 let closed=false,ready=false,allowingMove=false;
 const cursor=panel?.cursor;
 const initialCursor=cursor?.();
 const moveGuard=initialCursor?createMouseMoveGuard(initialCursor):undefined;
 const unlisten=panel?.monitor?.(gesture=>{
  if(closed)return;
  if(gesture==='approval'||gesture==='down')allowingMove=true;
  else if(gesture==='up'){allowingMove=false;moveGuard?.reset(cursor?.());}
  child.stdin.write(gesture+'\n');
 });
 let done:((ok:boolean)=>void)|undefined;
 let moveTimer:ReturnType<typeof setInterval>|undefined;
 const close=()=>{
  if(closed)return;
  closed=true;
  if(moveTimer){clearInterval(moveTimer);moveTimer=undefined;}
  unlisten?.();
  done?.(false);
  lines.close();
  child.stdin.end();
  if(child.exitCode===null&&child.signalCode===null)child.kill();
 };
 const lost=()=>{if(!closed){close();stop();}};
 if(cursor&&moveGuard){
  moveTimer=setInterval(()=>{
   if(closed)return;
   if(!moveGuard.sample(cursor(),allowingMove))lost();
  },25);
  moveTimer.unref();
 }
 child.once('error',lost);
 child.once('close',lost);
 child.stdout.on('error',lost);
 child.stdin.on('error',lost);
 lines.on('line',line=>{
  if(line==='ready'&&!ready)ready=true;
  else if(line==='ok'&&ready&&done)done(true);
  else lost();
 });
 return {close,async check(){
  if(closed||done)throw Error('assist_taken_over');
  if(cursor&&moveGuard){
   if(!moveGuard.sample(cursor(),allowingMove)){lost();throw Error('assist_taken_over');}
   allowingMove=false;
   moveGuard.reset(cursor());
  }
  const box=panel?.();
  const rect=box&&[box.x,box.y,box.width,box.height];
  const checked=await new Promise<boolean>(resolve=>{
   const timer=setTimeout(lost,1000).unref();
   done=ok=>{clearTimeout(timer);done=undefined;resolve(ok);};
   child.stdin.write(rect&&rect.every(Number.isFinite)?rect.join(' ')+'\n':'check\n');
  });
  if(!checked||closed)throw Error('assist_taken_over');
 }};
}
