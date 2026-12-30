import {useEffect,useRef,useState,type PointerEvent} from 'react';
import {quality} from '../../../../src/protocol/work-insights';
import {cached,coverage,number,tokens,type View} from './format';

function tick(n:number){
 const unit=n>=1e8?1e8:n>=1e4?1e4:1;
 return number(Number((n/unit).toPrecision(3)))+(unit===1e8?'亿':unit===1e4?'万':'');
}
const short=(date:string)=>date.slice(5).replace('-','/');
export type Plot='tokens'|'requests';
export function UsageTrend({view,plot,choose}:{view:View;plot:Plot;choose:(p:Plot)=>void}){
 const days=view.trend,last=days.length-1;
 const [highlight,highlightDate]=useState<string>();
 const [width,resize]=useState(700);
 const svg=useRef<SVGSVGElement>(null);
 useEffect(()=>{
  if(!svg.current)return;
  const observer=new ResizeObserver(([box])=>{if(box?.contentRect.width)resize(Math.round(box.contentRect.width));});
  observer.observe(svg.current);
  return ()=>observer.disconnect();
 },[days.length===0]);
 if(!days.length)return <section className="wi-panel" id="wi-trend" tabIndex={-1}>
  <h2>每日用量</h2><p className="wi-empty">当前没有可用的日统计。</p>
 </section>;
 const match=highlight?days.findIndex(d=>d.date===highlight):-1;
 const index=match<0?last:match,selected=days[index]!;
 const pick=(i:number)=>highlightDate(i===last?undefined:days[i]?.date);
 const interrupted=!!(selected.flags&(quality.gap|quality.paused));
 const request=plot==='requests';
 const all=days.map(d=>request?(d.requests||!(d.flags&(quality.gap|quality.paused))?d.requests:null):tokens(d));
 const reuse=days.map(d=>request?null:cached(d));
 const maximum=Math.max(...all.map(n=>n??0));
 const step=Math.max(1,10**Math.floor(Math.log10(Math.max(1,maximum/4))));
 const interval=Math.max(1,Math.ceil(maximum/(4*step)))*step;
 const max=interval*4,height=210,base=height-27,top=13;
 const left=Math.min(width/4,Math.max(34,tick(max).length*8+14)),right=Math.max(left+1,width-24);
 const x=(i:number)=>last?left+(right-left)*i/last:(left+right)/2;
 const y=(n:number)=>base-n/max*(base-top);
 const bars=last===0;
 const labelStep=Math.max(1,Math.ceil((last+1)/Math.max(2,Math.floor((right-left)/63))));
 const select=(e:PointerEvent<SVGSVGElement>)=>{
  const px=e.clientX-e.currentTarget.getBoundingClientRect().left;
  pick(Math.max(0,Math.min(last,Math.round((px-left)*last/(right-left)))));
 };
 const line=(values:(number|null)[],secondary:boolean)=>{
  let path='';
  return <g className={secondary?'wi-reused':'wi-primary'}>
   {values.map((n,i)=>{
    if(n==null)return null;
    const px=x(i);
    if(bars){
     const centre=px+(request?0:secondary?27:-27);
     return <rect key={i} x={centre-18} width="36" rx="4" y={y(n)} height={base-y(n)} fill="currentColor"/>;
    }
    path+=(values[i-1]==null?'M':'L')+px+','+y(n)+' ';
    const isolated=values[i-1]==null&&values[i+1]==null;
    if(last>30&&index!==i&&!isolated)return null;
    return <circle key={i} cx={px} cy={y(n)} r={index===i?4.7:3.1} fill="var(--sheet)" stroke="currentColor" strokeWidth="2.2"/>;
   })}
   {!bars&&<path d={path} stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round"
    strokeDasharray={secondary?'6 4':undefined} fill="none"/>}
  </g>;
 };
 const selection=request?'请求 '+number(all[index])+' 次':'已报告 Token '+number(all[index])+'，缓存命中 '+number(reuse[index]);
 return <section className="wi-panel wi-trend" id="wi-trend" tabIndex={-1}>
  <div className="wi-heading"><h2>每日用量</h2>
   <div className="wi-options" role="group" aria-label="趋势指标">
    <button aria-pressed={!request} onClick={()=>choose('tokens')}>Token</button>
    <button aria-pressed={request} onClick={()=>choose('requests')}>请求</button>
   </div>
  </div>
  <div className="wi-key">
   <span className="wi-primary"><i/>{request?'AI 请求':'已报告 Token'}</span>
   {!request&&<><span className="wi-reused"><i/>缓存命中 Token</span><small>命中量已包含在总量中</small></>}
  </div>
  <div className="wi-plot">
   <svg ref={svg} viewBox={`0 0 ${width} ${height}`} onPointerMove={select} onPointerDown={select}
    role="slider" aria-label="选择日期查看用量" tabIndex={0} aria-valuemin={1} aria-valuemax={days.length}
    aria-valuenow={index+1} aria-valuetext={selected.date+' '+selection+(interrupted?'，当日统计有中断':'')}
    onKeyDown={event=>{
     if(!['ArrowLeft','ArrowRight','ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
     event.preventDefault();
     pick(event.key==='Home'?0:event.key==='End'?last:Math.max(0,Math.min(last,index+(['ArrowLeft','ArrowDown'].includes(event.key)?-1:1))));
    }}>
    {[0,1,2,3,4].map(n=><g key={n}><line x1={left} x2={right} y1={y(n*interval)} y2={y(n*interval)} stroke="var(--edge)"/>
     <text x={left-9} y={y(n*interval)+4} textAnchor="end">{tick(n*interval)}</text></g>)}
    {days.map(({date},i)=>i===last||i%labelStep===0&&last-i>=labelStep?
     <text key={date} x={x(i)} y={height-5} textAnchor="middle">{short(date)}</text>:null)}
    {!bars&&<line x1={x(index)} x2={x(index)} y1={top} y2={base} stroke="var(--quiet)" opacity=".55" strokeDasharray="3 4"/>}
    {line(all,false)}{!request&&line(reuse,true)}
   </svg>
   {!all.some(n=>n!=null)&&<p>{request?'这段时间的请求统计已中断':'这段时间没有完整的用量回报'}</p>}
  </div>
  <div className="wi-readout">
   <time>{selected.date}</time>
   {request?<><strong>{number(all[index])} 次请求</strong><span>含重试 {number(all[index]==null?null:selected.retries)} 次</span></>:
    <><strong className="wi-primary">{number(all[index])} Token</strong>
     <strong className="wi-reused">命中 {number(reuse[index])}</strong>
     <span>用量回报 {coverage(selected.reported,selected.requests)}</span>
     <span>缓存回报 {coverage(selected.reads,selected.requests)}</span></>}
   {interrupted&&<span>当日统计有中断</span>}
  </div>
  {(view.first!==days[0]?.date||!request)&&<p className="wi-note">
   {view.first!==days[0]?.date&&`趋势从 ${days[0]?.date} 开始，仅保留最近 366 天。`}
   {!request&&'缺少回报的日期留空。仅一部分请求有回报时，图中显示已确认的用量。'}
  </p>}
 </section>;
}
