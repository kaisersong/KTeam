import {bloodStarter} from '../../wasm-plugin-guide';
import {useEffect,useRef,useState} from 'react';
import {BookOpen,Check,ChevronDown,CodeXml,Copy} from 'lucide-react';
import {authoringGuides,instructionsForAgent,type GuideTopic} from '../../plugin-authoring';
import {Modal} from './components';

function CopyInstructions({text,primary=false}:{text:string;primary?:boolean}){
 const [feedback,setFeedback]=useState<{text:string;copied:boolean}>();
 const active=feedback?.text===text?feedback:undefined;
 const timer=useRef<ReturnType<typeof setTimeout>>(undefined);
 useEffect(()=>()=>clearTimeout(timer.current),[]);
 const copy=async()=>{
  clearTimeout(timer.current);
  try{
   await navigator.clipboard.writeText(text);
   setFeedback({text,copied:true});
   timer.current=setTimeout(()=>setFeedback(undefined),2600);
  }catch{setFeedback({text,copied:false});}
 };
 return <>
  <button className={primary?'primary':'secondary'} type="button" onClick={()=>void copy()}>
   {active?.copied?<Check size={15}/>:<Copy size={15}/>}<span aria-live="polite">{active?.copied?'已复制说明':'复制给 Agent'}</span>
  </button>
  {active&&!active.copied&&<div className="pc-manual">
   <p role="alert">无法访问剪贴板，请手动复制下面的说明。</p>
   <textarea aria-label="给 Agent 的开发说明" readOnly value={text} onFocus={event=>event.currentTarget.select()} rows={4}/>
  </div>}
 </>;
}


function GuideDialog({close,tryExample}:{close:()=>void;tryExample:()=>void}){
 const [topic,select]=useState<GuideTopic>('header');
 const [request,write]=useState('');
 const guide=authoringGuides[topic];
 return <Modal title="KTeam 插件开发指南" className="pc-dialog pc-guide" onClose={close}>
  <div className="pc-tabs" role="group" aria-label="插件类型">
   {(['header','wasm','shortcut'] as const).map(value=><button type="button" key={value} aria-pressed={value===topic}
    onClick={()=>select(value)}>{authoringGuides[value].title}</button>)}
  </div>
  <div className="pc-scroll" key={topic}>
   <p className="pc-note">{guide.intro}</p>
   <label className="pc-request">你的需求（选填）
    <input value={request} maxLength={1200} onChange={e=>write(e.target.value)}
     placeholder={topic==='shortcut'?'例如，帮我把会议记录整理成待办清单':
      topic==='wasm'?'例如，按用量和阶梯单价计算每月费用':'例如，在项目助理顶栏打开项目进度看板'}/>
   </label>
   <p className="pc-handoff">点「复制给 Agent」，将需求、开发规范和示例一起粘贴给你的 Agent。
    {topic==='shortcut'?'拿到文件后，回到插件页点「添加指令」。':'拿到文件后，回到插件页点「安装插件」。'}</p>
   <details className="pc-example">
    <summary>查看开发规范<ChevronDown size={15} aria-hidden="true"/></summary>
    <ol className="pc-steps">{guide.steps.map(([title,body])=><li key={title}>
     <strong>{title}</strong><p>{body}</p>
    </li>)}</ol>
   </details>
   <details className="pc-example">
    <summary>{topic==='wasm'?'查看源码和打包脚本':'查看清单示例'}<ChevronDown size={15} aria-hidden="true"/></summary>
    <pre>{topic==='wasm'?bloodStarter:JSON.stringify(guide.example,null,2)}</pre>
   </details>
  </div>
  <footer className="pc-dialog-footer">
   {topic==='shortcut'&&<button className="text-button" type="button" onClick={tryExample}>预览示例指令</button>}
   <CopyInstructions text={instructionsForAgent(topic,request)} primary/>
  </footer>
 </Modal>;
}

export function PluginGuide({example}:{example:()=>void}){
 const [open,setOpen]=useState(false);
 return <>
  <section className="pc-callout" aria-label="让 Agent 开发插件">
   <CodeXml size={24} aria-hidden="true"/>
   <div><h3>让 Agent 开发插件</h3><p>交互页面、Blood 本机计算和聊天指令，均可交给 Agent 开发。</p></div>
   <div className="pc-actions">
    <button type="button" className="text-button" onClick={()=>setOpen(true)}><BookOpen size={15}/>开发指南</button>
    <CopyInstructions text={instructionsForAgent('header')}/>
   </div>
  </section>
  {open&&<GuideDialog close={()=>setOpen(false)} tryExample={()=>{setOpen(false);example();}}/>}
 </>;
}
