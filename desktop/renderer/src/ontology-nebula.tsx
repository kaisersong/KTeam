import {useCallback,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {ArrowLeft,ArrowUpRight,ChevronRight,Focus,Minus,Orbit,Pause,Play,Plus,Search,X} from 'lucide-react';
import {
  describe,focusScene,indexGraph,kinds,names,neighbors,overview,searchGraph,
  type Kind,type NebulaGraph,type Star,
} from './ontology-nebula-model.js';
import {controls} from './ontology-nebula-controls.js';
import './ontology-nebula.css';

export type {NebulaGraph} from './ontology-nebula-model.js';
type Props={graph:NebulaGraph; onClose?:()=>void; onTopic?:(label:string)=>void};
type Pick=(star?:Star)=>void;
const count=(n:number)=>n.toLocaleString('zh-CN');
const when=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',
  day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function date(star:Star) {
  return star.time!==undefined && Math.abs(star.time)<=8.64e15 ? when.format(star.time) : '';
}
function Dot({kind}:{kind:Kind}) {
  return <span className={'on-dot on-'+kind}/>;
}

function Results({items,select,caption}:{
  items:Star[]; select:Pick; caption:(node:Star)=>string;
}) {
  const [limit,setLimit]=useState(28);
  return <>
    {items.slice(0,limit).map(node=>
      <button type="button" key={node.id} className="on-item" onClick={()=>select(node)}>
        <Dot kind={node.kind}/>
        <span><bdi>{node.label}</bdi><small>{caption(node)}</small></span>
        <ChevronRight size={14}/>
      </button>)}
    {items.length>limit && <button type="button" className="on-more" onClick={()=>setLimit(limit+60)}>
      加载更多 · 还有 {count(items.length-limit)} 项
    </button>}
  </>;
}

function Find({stars,select}:{stars:Star[];select:Pick}) {
  const [query,setQuery]=useState(''),[open,setOpen]=useState(false);
  const input=useRef<HTMLInputElement>(null);
  const results=useMemo(()=>open ? searchGraph(stars,query) : [],[stars,query,open]);
  function choose(node?:Star) {
    if (!node) return;
    setQuery('');
    setOpen(false);
    input.current?.blur();
    select(node);
  }
  return <div className="on-find" onBlur={e=>{if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);}}
    onKeyDown={e=>{
      if (e.key==='Escape' && open) {
        e.stopPropagation();
        e.preventDefault();
        setOpen(false);
        input.current?.blur();
      }
    }}>
    <div className="on-field">
      <Search size={16}/>
      <input ref={input} aria-label="搜索全部节点" placeholder="搜索主题、群消息或会议" value={query}
        onChange={e=>{setQuery(e.target.value); setOpen(true);}} onFocus={()=>setOpen(true)}
        onKeyDown={e=>{
          if (e.key==='Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            choose(results[0]);
          }
        }}/>
      {query && <button type="button" aria-label="清空搜索" onClick={()=>{setQuery('');input.current?.focus();}}>
        <X size={15}/>
      </button>}
    </div>
    {open && <div className="on-results on-glass" key={query}>
      <small role="status">{query.trim() ? '全图匹配' : '全部节点'} · {count(results.length)}</small>
      {results.length ? <Results items={results} select={choose} caption={s=>s.kind==='topic'
        ? names[s.kind]+' · '+count(s.links.size)+' 条关联记录' : date(s) || names[s.kind]}/>
        : <p>没有匹配的节点</p>}
    </div>}
  </div>;
}

function Details({selection,select,back,onTopic}:{
  selection:ReturnType<typeof neighbors>; select:Pick; back?:()=>void; onTopic?:Props['onTopic'];
}) {
  const {center,direct,indirect,shared}=selection;
  const [second,setSecond]=useState(false);
  const topic=center.kind==='topic';
  const rows=second ? indirect : direct;
  const groups=topic ? direct.filter(s=>s.kind==='message').length : 0;
  return <aside className="on-detail on-glass" aria-label="节点详情">
    <div className="on-line">
      {back && <button type="button" aria-label="上一个节点" title="上一个节点" onClick={back}><ArrowLeft size={17}/></button>}
      <Dot kind={center.kind}/>{names[center.kind]}
      <button type="button" aria-label="返回全图" title="返回全图" onClick={()=>select()}><X size={17}/></button>
    </div>
    <h3><bdi>{center.label}</bdi></h3>
    <p>{topic ? count(groups)+' 条群消息 · '+count(direct.length-groups)+' 场会议'
      : [date(center) && date(center)+' 北京时间',count(direct.length)+' 个主题'].filter(Boolean).join(' · ')}</p>
    {onTopic && topic && <button type="button" className="on-topic-link" onClick={()=>onTopic(center.label)}>
      查看主题时间线 <ArrowUpRight size={14}/>
    </button>}
    <div className="on-switch">
      <button type="button" aria-pressed={!second} onClick={()=>setSecond(false)}>
        {topic?'来源记录':'关联主题'} {count(direct.length)}
      </button>
      <button type="button" aria-pressed={second} onClick={()=>setSecond(true)}>
        {topic?'同源主题':'同主题记录'} {count(indirect.length)}
      </button>
    </div>
    <div className="on-list" key={String(second)}>
      {rows.length ? <Results items={rows} select={select} caption={node=>{
        const relation=second ? '共享 '+count(shared.get(node)!)+' '+(topic?'条记录':'个主题')
          : describe(center.links.get(node)!);
        return [relation,date(node)].filter(Boolean).join(' · ');
      }}/> : <p>{second ? '没有共同关联的节点' : '暂无关联记录'}</p>}
    </div>
  </aside>;
}

export function OntologyNebula({graph,onClose,onTopic}:Props) {
  const index=useMemo(()=>indexGraph(graph),[graph]);
  const [enabled,setEnabled]=useState<ReadonlySet<Kind>>(()=>new Set(kinds));
  const [history,setHistory]=useState<Star[]>([]);
  const [playing,setPlaying]=useState(false),[percent,setPercent]=useState(100);
  const canvas=useRef<HTMLCanvasElement>(null);
  const controller=useRef<ReturnType<typeof controls>|null>(null);
  const center=history.at(-1);
  const selection=useMemo(()=>center && neighbors(center),[center]);
  const scene=useMemo(()=>selection ? focusScene(selection) : overview(index.stars,enabled),[index,selection,enabled]);
  const select=useCallback<Pick>(star=>{
    canvas.current?.focus({preventScroll:true});
    setHistory(h=>!star ? [] : h.at(-1)===star ? h : [...h.slice(-39),star]);
  },[]);
  useLayoutEffect(()=>{
    const view=controls(canvas.current!,{select,setPercent,setPlaying});
    controller.current=view;
    return ()=>{view.dispose();controller.current=null;};
  },[select]);
  useLayoutEffect(()=>setHistory([]),[index]);
  useLayoutEffect(()=>controller.current?.change(scene),[scene]);

  const back=()=>{
    canvas.current?.focus({preventScroll:true});
    setHistory(h=>h.slice(0,-1));
  };
  return <section className={'ontology-nebula'+(selection?' on-focused':'')} aria-label="本体星云"
    onKeyDown={e=>{
      if (e.key!=='Escape' || e.nativeEvent.isComposing) return;
      if (selection) { e.stopPropagation(); e.preventDefault(); back(); }
      else if (onClose) { e.preventDefault(); onClose(); }
    }}>
    <div className="on-top">
      <div className="on-title">
        <Orbit size={28} strokeWidth={1.55}/>
        <div><h2>本体星云</h2>
          <small>{count(index.stars.length)} 个节点 · {count(index.total)} 条关系</small>
        </div>
      </div>
      {onClose && <button type="button" className="on-close" onClick={onClose} title="关闭星云" aria-label="关闭星云">
        <X size={20}/>
      </button>}
      <Find stars={index.stars} select={select}/>
    </div>
    <div className="on-filters" aria-label="筛选节点">
      {kinds.map(kind=>
        <button type="button" key={kind} aria-pressed={enabled.has(kind)}
          title={(enabled.has(kind)?'隐藏':'显示')+names[kind]}
          disabled={!index.counts[kind] || (enabled.has(kind) && !kinds.some(k=>k!==kind && enabled.has(k) && index.counts[k]))}
          onClick={()=>{
            const next=new Set(enabled);
            if (!next.delete(kind)) next.add(kind);
            setEnabled(next);
          }}><Dot kind={kind}/>{names[kind]} <span>{count(index.counts[kind])}</span></button>
      )}
    </div>
    <div className="on-stage">
      <canvas ref={canvas} tabIndex={0}
        aria-label="星云图。方向键旋转，加减号缩放，空格暂停或继续，回车选中，数字 0 复位。"/>
      {!scene.points.length && <p className="on-empty">{index.stars.length?'当前筛选没有节点':'暂无可展示的节点'}</p>}
      <div className="on-toolbar on-glass">
        <button type="button" title={playing?'暂停旋转':'开始旋转'} onClick={()=>controller.current?.play(!playing)}>
          {playing?<Pause size={15}/>:<Play size={15}/>}{playing?'暂停':'旋转'}
        </button>
        <i/>
        <button type="button" title="缩小" aria-label="缩小" disabled={percent<=45} onClick={()=>controller.current?.zoom(.8)}>
          <Minus size={17}/>
        </button>
        <output>{percent}%</output>
        <button type="button" title="放大" aria-label="放大" disabled={percent>=800} onClick={()=>controller.current?.zoom(1.25)}>
          <Plus size={17}/>
        </button>
        <i/>
        <button type="button" title="复位视角" aria-label="复位视角" onClick={()=>controller.current?.reset()}>
          <Focus size={17}/>
        </button>
      </div>
      <span className="on-tip">拖动旋转 · 放大查看更多 · 点击节点聚焦</span>
    </div>
    {selection && <Details key={selection.center.id} selection={selection} select={select}
      back={history.length>1 ? back : undefined} onTopic={onTopic}/>}
  </section>;
}
