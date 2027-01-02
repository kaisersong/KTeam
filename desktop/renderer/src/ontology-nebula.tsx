import {useCallback,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {ArrowLeft,ArrowUpRight,ChevronRight,Focus,Minus,Orbit,Pause,Play,Plus,Search,X} from 'lucide-react';
import {tagCounts} from '../../../src/ontology/domain-tags';
import {taggedGraph} from './ontology-map';
import {
  collaborationScene,describe,focusScene,indexGraph,kinds,names,neighbors,overview,createGraphSearch,
  type Kind,type NebulaGraph,type Star,
} from './ontology-nebula-model.js';
import {controls} from './ontology-nebula-controls.js';
import {collaborationCaption,rankedPeers,matchesPeer,type GraphView,type PeerFilter} from './ontology-network.js';
import type {GraphScene} from '../../../src/protocol/official-plugins';
import './ontology-nebula.css';

export type {NebulaGraph} from './ontology-nebula-model.js';
type Props={graph:NebulaGraph;onClose?:()=>void;onTopic?:(label:string)=>void;onKnowledge?:(term:string)=>void;initialTag?:string;initialNode?:string;expand?:(id:string)=>void;actions?:React.ReactNode;initialView?:GraphView;mode?:GraphView;peerFilter?:PeerFilter;presets?:GraphScene[]};
type Pick=(star?:Star)=>void;
const count=(n:number)=>n.toLocaleString('zh-CN');
const when=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',
  day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
function date(star:Star) {
  return star.time!==undefined && Math.abs(star.time)<=8.64e15 ? when.format(star.time) : '';
}
function sourceCaption(star:Star){
  if(star.person)return collaborationCaption(star);
  const source=star.origin&&!star.label.startsWith(star.origin+' · ')?star.origin+' · '+names[star.kind]:undefined;
  return [source,date(star)].filter(Boolean).join(' · ');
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
      <button type="button" key={node.id} className="on-item" title={node.label+' · '+caption(node)} onClick={()=>select(node)}>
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
  const search=useMemo(()=>createGraphSearch(stars),[stars]);
  const results=useMemo(()=>open ? search(query) : [],[search,query,open]);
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
      <input ref={input} aria-label="搜索全部节点" placeholder="搜索姓名、主题、群名或编号" value={query}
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
        ? names[s.kind]+' · '+count(s.links.size)+' 条关联' : sourceCaption(s) || names[s.kind]}/>
        : <p>没有匹配的节点</p>}
    </div>}
  </div>;
}

function Details({selection,select,back,onTopic,onKnowledge}:{
  selection:ReturnType<typeof neighbors>; select:Pick; back?:()=>void; onTopic?:Props['onTopic'];onKnowledge?:Props['onKnowledge'];
}) {
  const {center,direct,indirect,shared}=selection;
  const [second,setSecond]=useState(false);
  const topic=center.kind==='topic';
  const p=center.person;
  const rows=second ? indirect : p&&!p.owner?direct.filter(s=>!s.person):direct;
  const peers=direct.filter(s=>s.person&&!s.person.owner).length;
  const topics=direct.filter(s=>s.kind==='topic').length;
  const groups=topic ? direct.filter(s=>s.kind==='message').length : 0;
  const meetings=topic ? direct.filter(s=>s.kind==='meeting').length : 0;
  const documents=topic ? direct.filter(s=>s.kind==='document').length : 0;
  const facts=groups+meetings+documents;
  return <aside className="on-detail on-glass" aria-label="节点详情">
    <div className="on-line">
      {back && <button type="button" aria-label="上一个节点" title="上一个节点" onClick={back}><ArrowLeft size={17}/></button>}
      <Dot kind={center.kind}/>{center.origin&&center.origin+' · '}{p?.owner?'我':names[center.kind]}
      <button type="button" aria-label="返回全图" title="返回全图" onClick={()=>select()}><X size={17}/></button>
    </div>
    <h3><bdi>{center.label}</bdi></h3>
    {topic && !!center.tags?.length && <div className="on-tags" aria-label="自动领域标签">
      {center.tags.map(tag=><span key={tag}>{tag}</span>)}
    </div>}
    <p>{p?collaborationCaption(center):topic ? (facts?[groups&&count(groups)+' 条群消息',meetings&&count(meetings)+' 场会议',documents&&count(documents)+' 份文档'].filter(Boolean).join(' · '):'知识本体 · 暂无关联来源')
      : [date(center) && date(center)+' 北京时间',topics&&count(topics)+' 个主题',peers&&count(peers)+' 位协作人',center.origin&&center.id].filter(Boolean).join(' · ')}</p>
    {p&&!p.owner&&!!p.meetings&&<p>共同日程仅表示同列参与人，无法确认出席。</p>}
    {onKnowledge && center.storedTerm && <button type="button" className="on-topic-link" onClick={()=>onKnowledge(center.storedTerm!)}>
      在知识本体中查看 <ArrowUpRight size={14}/>
    </button>}
    {onTopic && topic && facts>0 && <button type="button" className="on-topic-link" onClick={()=>onTopic(center.label)}>
      查看主题时间线 <ArrowUpRight size={14}/>
    </button>}
    <div className="on-switch">
      <button type="button" aria-pressed={!second} onClick={()=>setSecond(false)}>
        {p?p.owner?'协作人':'共同记录':topic?'来源与标签':peers?'主题与协作人':'关联主题'} {count(direct.length-(p&&!p.owner?1:0))}
      </button>
      <button type="button" aria-pressed={second} onClick={()=>setSecond(true)}>
        {p?.owner?'共同记录':topic||p?'相关主题':'相关节点'} {count(indirect.length)}
      </button>
    </div>
    <div className="on-list" key={String(second)}>
      {rows.length ? <Results items={rows} select={select} caption={node=>{
        const relation=second ? '关联 '+count(shared.get(node)!)+' '+(p?.owner?'位协作人':topic||p?'条记录':'个节点')
          : p?.owner?'':describe(center.links.get(node)!);
        return [relation,sourceCaption(node)].filter(Boolean).join(' · ');
      }}/> : <p>{second ? '没有共同关联的节点' : '暂无关联记录'}</p>}
    </div>
  </aside>;
}

export function OntologyNebula({graph,onClose,onTopic,onKnowledge,initialTag='',initialNode,expand,actions,initialView,mode,peerFilter='all',presets}:Props) {
  const [tab,setTab]=useState<GraphView>(initialView??(initialTag||initialNode&&!/^(ME|P\d+)$/.test(initialNode)?'topics':'people'));
  const network=useMemo(()=>graph.nodes.some(n=>n.person?.owner),[graph]);
  const [presetTitle,choosePreset]=useState('');
  const available=presets?.filter(item=>network||item.mode!=='people');
  const preset=available?.find(item=>item.title===presetTitle)??available?.[0];
  const people=network&&(mode??preset?.mode??tab)==='people';
  const filter=preset?.mode==='people'?preset.filter:peerFilter;
  const [tag,setTag]=useState(initialTag);
  const tags=useMemo(()=>tagCounts(graph.nodes.map(node=>node.tags??[])),[graph]);
  const activeTag=!people&&tags.some(t=>t.label===tag)?tag:'';
  const index=useMemo(()=>indexGraph(taggedGraph(graph,activeTag)),[graph,activeTag]);
  const [custom,setEnabled]=useState<ReadonlySet<Kind>>();
  const enabled=useMemo(()=>custom??new Set<Kind>(preset?.mode==='topics'?preset.kinds:kinds),[custom,preset]);
  const [history,setHistory]=useState<Star[]>([]);
  const [playing,setPlaying]=useState(false),[percent,setPercent]=useState(100);
  const canvas=useRef<HTMLCanvasElement>(null);
  const controller=useRef<ReturnType<typeof controls>|null>(null);
  const center=history.at(-1);
  const selection=useMemo(()=>center && neighbors(center),[center]);
  const scene=useMemo(()=>{
    if(selection)return focusScene(selection);
    const owner=people&&index.stars.find(s=>s.person?.owner);
    if(owner)return collaborationScene(owner,rankedPeers(index.stars).filter(s=>matchesPeer(s,filter)));
    return overview(index.stars,enabled);
  },[index,selection,enabled,people,filter]);
  const select=useCallback<Pick>(star=>{
    if(expand&&star){expand(star.id);return;}
    canvas.current?.focus({preventScroll:true});
    setHistory(h=>!star ? [] : h.at(-1)===star ? h : [...h.slice(-39),star]);
  },[expand]);
  useLayoutEffect(()=>{
    const view=controls(canvas.current!,{select,setPercent,setPlaying});
    controller.current=view;
    return ()=>{view.dispose();controller.current=null;};
  },[select]);
  const initialized=useRef(false);
  useLayoutEffect(()=>{
    if(!initialized.current){
      initialized.current=true;
      const focus=initialNode&&index.stars.find(s=>s.id===initialNode);
      setHistory(focus?[focus]:[]);
    }else{
      // Rebind to the fresh authorized graph. A recycled slot can never
      // silently switch a selection to a different colleague.
      setHistory(old=>old.flatMap(node=>{
        const matched=index.stars.filter(s=>s.kind===node.kind&&s.label===node.label&&
          (s.kind==='topic'||s.kind==='person'||s.id===node.id));
        return matched.length===1?matched:[];
      }));
    }
  },[index,initialNode]);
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
    {!expand&&<div className="on-top">
      <div className="on-title">
        <Orbit size={28} strokeWidth={1.55}/>
        <div><h2>本体星云</h2>
          <small>{count(index.stars.length)} 个节点 · {count(index.total)} 条关系</small>
        </div>
      </div>
      {onClose && <button type="button" className="on-close" onClick={onClose} title="关闭星云" aria-label="关闭星云">
        <X size={20}/>
      </button>}
      <Find key={activeTag} stars={index.stars} select={select}/>
    </div>}
    {!expand&&<div className="on-filters" aria-label="筛选节点">
      {available?<div className="on-views on-presets" role="group" aria-label="星云视图">
        {available.map(item=><button type="button" key={item.title} aria-pressed={item===preset}
          onClick={()=>{choosePreset(item.title);setEnabled(undefined);setTag('');select();}}>{item.title}</button>)}
      </div>:network&&<div className="on-views" role="group" aria-label="星云视图">
        <button type="button" aria-pressed={people} onClick={()=>{setTab('people');select();}}>我的协作</button>
        <button type="button" aria-pressed={!people} onClick={()=>{setTab('topics');select();}}>知识主题</button>
      </div>}
      {people?<span className="on-legend"><i/>群内互动<i/>仅共同日程</span>:<>
      {tags.length>0 && <select aria-label="按领域标签筛选" value={activeTag} onChange={e=>{setTag(e.target.value);select();}}>
        <option value="">全部领域</option>
        {tags.map(t=><option key={t.label} value={t.label}>{t.label} · {count(t.count)}</option>)}
      </select>}
      {kinds.filter(kind=>kind!=='person'&&index.counts[kind]>0).map(kind=>
        <button type="button" key={kind} aria-pressed={enabled.has(kind)}
          title={(enabled.has(kind)?'隐藏':'显示')+names[kind]}
          disabled={!index.counts[kind] || (enabled.has(kind) && !kinds.some(k=>k!=='person'&&k!==kind && enabled.has(k) && index.counts[k]))}
          onClick={()=>{
            const next=new Set(enabled);
            if (!next.delete(kind)) next.add(kind);
            setEnabled(next);
          }}><Dot kind={kind}/>{names[kind]} <span>{count(index.counts[kind])}</span></button>
      )}</>}
      {actions}
    </div>}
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
      back={history.length>1 ? back : undefined} onTopic={onTopic} onKnowledge={onKnowledge}/>}
  </section>;
}
