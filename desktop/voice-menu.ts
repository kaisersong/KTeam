// App-menu items and the global shortcut are passive launchers. Only the
// phone needs a renderer owner. It can run behind a closed macOS window.
type Panel={dock:()=>Promise<void>;open:()=>void;shortcut:()=>void};
type Entry='dock'|'assist'|'shortcut';
type Dependencies={
 panel:()=>Promise<Panel>;
 prepareOwner:()=>Promise<void>;
 notify:(message:string)=>void;
};

export async function openVoiceMenu(entry:Entry,{panel,prepareOwner,notify}:Dependencies){
 try{
  if(entry==='dock')await prepareOwner();
  const target=await panel();
  if(entry==='dock')await target.dock();
  else if(entry==='shortcut')target.shortcut();
  else target.open();
 }catch(error){
  const reason=error instanceof Error?error.message:'';
  if(reason==='assist_cancelled')return;
  notify(reason==='voice_busy'?'请先结束正在进行的录音或通话。':
   reason==='assist_busy'?'请先结束已有的窗口协作。':'暂时无法打开语音浮窗，请重试。');
 }
}

type MainWindow={
 isDestroyed():boolean;
 once(event:'ready-to-show',listener:()=>void):unknown;
 show():void;
 focus():void;
};

// Coalesce owner creation while its renderer loads. Explicit Dock opens,
// notification navigation and ordinary launches retain foreground intent.
export function mainWindowEntry<W extends MainWindow>(current:()=>W|undefined,create:()=>W,load:(win:W)=>Promise<void>){
 let pending:{owner:W;ready:Promise<void>}|undefined;
 return async(foreground:boolean)=>{
  const existing=current();
  if(existing&&!existing.isDestroyed()){
   if(foreground){existing.show();existing.focus();}
   if(pending?.owner===existing)await pending.ready;
   return;
  }
  const owner=create();
  if(foreground)owner.once('ready-to-show',()=>{
   if(current()===owner&&!owner.isDestroyed())owner.show();
  });
  const task={owner,ready:load(owner)};
  pending=task;
  try{await task.ready;}
  finally{if(pending===task)pending=undefined;}
 };
}
