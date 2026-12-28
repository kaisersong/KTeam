export const COMPOSER_TYPING_IDLE_MS=1500;

export interface ComposerTypingEvent {
 type:'focus'|'blur'|'input'|'keydown'|'compositionstart'|'compositionupdate'|'compositionend'|'idle';
 key?:string;
}

/** Idle focus is not typing. Only real input or IME composition keeps L1 deferred. */
export function createComposerTyping(report:(typing:boolean)=>void,now=()=>Date.now(),idleMs=COMPOSER_TYPING_IDLE_MS){
 let lastActivity=Number.NEGATIVE_INFINITY,composing=false,timer:ReturnType<typeof setTimeout>|undefined;
 const active=()=>composing||now()-lastActivity<idleMs;
 const emit=()=>report(active());
 const schedule=()=>{if(timer)clearTimeout(timer);timer=setTimeout(()=>{timer=undefined;if(!composing)report(false);},idleMs);timer.unref?.();};
 return {
  active,
  handle(event:ComposerTypingEvent){
   if(event.type==='focus'||event.type==='blur'){if(event.type==='blur'&&!composing){lastActivity=Number.NEGATIVE_INFINITY;report(false);}return active();}
   if(event.type==='compositionstart'||event.type==='compositionupdate'){composing=true;lastActivity=now();emit();schedule();return true;}
   if(event.type==='compositionend'){composing=false;lastActivity=now();emit();schedule();return active();}
   if(event.type==='idle'){if(!composing){lastActivity=Number.NEGATIVE_INFINITY;report(false);}return active();}
   if(event.type==='keydown'&&(event.key==='Shift'||event.key==='Meta'||event.key==='Control'||event.key==='Alt'||event.key==='Tab'||event.key==='Escape'))return active();
   lastActivity=now();emit();schedule();return true;
  },
  close(){if(timer)clearTimeout(timer);timer=undefined;composing=false;lastActivity=Number.NEGATIVE_INFINITY;report(false);}
 };
}
