import {ProductLogo} from './product-logo';
import {useState} from 'react';
import {ChevronDown,CloudDownload,RefreshCw} from 'lucide-react';
import {sourceNames,type CommunicationProfile,type WorkHabit,type FeedStatus,type PullSource} from '../../../src/ontology/relation-types';
import type {Relations} from './ontology-relations';

const fmt=new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const n=(value:number)=>value.toLocaleString('zh-CN');
const sample=JSON.stringify({records:[{
 id:'doc-42',version:1,kind:'document',occurredAt:1767225600000,title:'交付流程',text:'交付流程包含验收与移交。'
}]},null,2);
const issues={
 account:'原账号不可用，已隐藏该来源。请在连接器核对登录状态。',
 unavailable:'本次读取失败，会自动重试。',partial:'部分来源未读完，将从上次位置继续。',
 paused:'工作已暂停',gap:'超过可回查的时间范围，部分历史消息缺失。',
};
function latest(feed:FeedStatus){
 if(feed.issue==='account')return issues.account;
 if(feed.running)return '正在同步…';
 if(feed.issue)return issues[feed.issue];
 if(feed.provider==='mcp')return feed.last?'最近写入 '+fmt.format(feed.last):'等待首次写入';
 if(!feed.enabled)return '已暂停';
 return feed.last?'更新至 '+fmt.format(feed.through):'等待同步';
}
function Feed({feed,source,onConnect}:{feed:FeedStatus;source:Relations;onConnect?:()=>void}){
 const [confirm,setConfirm]=useState(false);
 const {enabled,provider,id,revision}=feed;
 const change=(operation:'pause'|'enable'|'refresh'|'revoke')=>void source.mutate({id,revision,operation});
 const counts=[feed.groups&&n(feed.groups)+' 个群',feed.messages&&n(feed.messages)+' 条群消息',
  feed.meetings&&n(feed.meetings)+' 场会议',feed.documents&&n(feed.documents)+' 份文档',
  feed.blocked&&n(feed.blocked)+' 个群不可读'].filter(Boolean).join(' · ');
 return <div className="kg-source">
  <div><strong><ProductLogo product={provider} kind="connector"/>{feed.label}</strong><small>{provider==='mcp'?'MCP · ':''}{latest(feed)}</small>
   {counts&&<small>{counts}</small>}</div>
  {provider==='mcp'?confirm?<><span>撤销后将隐藏此来源的关系</span>
    <button type="button" className="text-link" onClick={()=>setConfirm(false)}>取消</button>
    <button type="button" className="secondary" onClick={()=>change('revoke')}>确认撤销</button></>:
   <button type="button" className="text-link" onClick={()=>setConfirm(true)}>撤销授权</button>:<>
   {feed.issue==='account'&&onConnect&&<button type="button" className="text-link" onClick={onConnect}>连接器</button>}
   {enabled&&<button type="button" className="text-link" disabled={feed.running} onClick={()=>change('refresh')}>立即更新</button>}
   <button type="button" className="secondary" onClick={()=>change(enabled?'pause':'enable')}>{enabled?'暂停':'恢复'}</button>
  </>}
 </div>;
}

const habitLabels:Record<WorkHabit,string>={evidence:'核对数据和依据',options:'比较方案',owner:'明确负责人',timing:'确认时间',progress:'跟进进展'};
function Communication({profile}:{profile:CommunicationProfile}){
 const traits=[profile.concise?'偏好短句':'',profile.openEnd?'常省略句号':'',profile.polite?'常用礼貌请求':'',profile.questioning?'常以提问推进讨论':''].filter(Boolean);
 return <details className="kg-communication">
  <summary><ChevronDown size={14} aria-hidden="true"/>我的沟通习惯 <span>{traits.slice(0,2).join(' · ')||'根据本人发言归纳'}</span></summary>
  <p>最近 180 天内，已分析 {n(profile.samples)} 条可核验的本人群发言，长度中位数为 {profile.median} 个字符。{traits.length?traits.join('，')+'。':''}</p>
  {profile.habits.length>0&&<p>经常涉及{profile.habits.map(h=>habitLabels[h.key]+'（'+h.count+' 条）').join('、')}。</p>}
  <p>小 K 用这些统计调整回复措辞和追问方向。习惯分析只记录统计特征。暂停云之家数据源后停止使用。</p>
 </details>;
}

export function OntologySources({source,onConnect,initiallyOpen=false}:{source:Relations;onConnect?:()=>void;initiallyOpen?:boolean}){
 const [open,setOpen]=useState(initiallyOpen),[label,setLabel]=useState(''),[saved,setSaved]=useState(false);
 const feeds=source.feeds;
 const counts=feeds.filter(f=>f.enabled&&f.provider!=='mcp');
 const profile=counts.find(f=>f.provider==='yzj'&&!f.issue)?.communication;
 const latestFeed=feeds.find(f=>f.issue||f.running)??counts[0]??feeds[0];
 const info=latestFeed?latest(latestFeed):'连接工作群和会议，自动建立关系';
 return <section className="kg-sources" aria-label="知识本体数据源">
  <div className="kg-summary">
   <button type="button" className="kg-toggle" onClick={()=>setOpen(!open)} aria-expanded={open}>
    <CloudDownload size={16}/>数据源{feeds.length?' · '+feeds.length:''}<ChevronDown size={14}/></button>
   <span role="status">{latestFeed&&(feeds.length>1||latestFeed.provider==='mcp')&&latestFeed.label+' · '}
    {counts.length===1&&!latestFeed?.issue&&!latestFeed?.running?'自动更新 · ':''}{info}</span>
   {counts.length===1&&!open&&<button type="button" className="text-link" disabled={source.writing||counts[0]!.running}
    onClick={()=>void source.mutate({operation:'refresh',id:counts[0]!.id,revision:counts[0]!.revision})}>
     <RefreshCw size={13}/>立即更新</button>}
  </div>
  {source.error&&<div className="settings-error kg-error" role="alert"><span>{source.error}</span>
   {onConnect&&/连接器|账号/.test(source.error)&&<button type="button" className="text-link" onClick={onConnect}>打开连接器</button>}
   <button type="button" className="text-link" onClick={source.refresh}>刷新</button></div>}
  {profile?<Communication profile={profile}/>:counts.some(f=>f.provider==='yzj'&&!f.issue)&&
   <p className="kg-learning">小 K 根据你在工作群的发言归纳沟通习惯，收集到足够样本后会显示在这里。</p>}
  {open&&<fieldset className="kg-options" disabled={source.writing}>
   <p>小 K 根据已授权的工作群和会议整理知识，不读取单聊。云之家的群内回复、定向提及和共同日程用于展示协作关系。首次回查最多 180 天，企微群消息最多 7 天。后台每 30 分钟更新，暂停后保留已有关系。
    {onConnect&&<button type="button" className="text-link" onClick={onConnect}>管理连接器</button>}</p>
   {feeds.map(f=><Feed key={f.id} feed={f} source={source} onConnect={onConnect}/>)}
   {(Object.keys(sourceNames) as PullSource[]).filter(p=>!feeds.some(f=>f.provider===p)).map(provider=>
    <div className="kg-source" key={provider}>
     <strong><ProductLogo product={provider} kind="connector"/>{sourceNames[provider]}</strong>
     <button type="button" className="secondary" onClick={()=>void source.mutate({operation:'enable',provider,revision:0})}>
      开启自动更新</button>
    </div>)}
   <div className="kg-mcp">
    <strong><ProductLogo product="mcp" size={16}/>接入第三方数据源 · MCP</strong>
    <p>每个来源单独授权。配置文件含密钥，只交给可信的本机客户端。通过 <code>ontology_ingest</code> 提交或撤回自己的消息、会议和文档，不可读取其他来源或发布口径。</p>
    <div><input aria-label="第三方数据源名称" placeholder="数据源名称" value={label} maxLength={48}
     onChange={e=>{setSaved(false);setLabel(e.target.value);}}/>
     <button type="button" className="secondary" disabled={!label.trim()}
      onClick={async()=>{if(await source.mutate(label.trim())){setLabel('');setSaved(true);}}}>导出 MCP 配置</button></div>
    {saved&&<p role="status">已保存专用配置，可导入本机 MCP 客户端。</p>}
    <details><summary>查看写入示例</summary>
     <p>在本机客户端导入配置后，调用 <code>ontology_ingest</code>。每批最多 30 条，JSON 不超过 15,000 字节。时间用 Unix 毫秒。</p>
     <pre>{sample}</pre>
     <p>类型支持 <code>message</code>、<code>meeting</code> 和 <code>document</code>。更新时保持 id 和类型不变，递增 version。撤回时去掉 title 和 text，增加 <code>"removed": true</code> 并递增版本。相同版本和内容可以安全重试。</p>
    </details>
   </div>
  </fieldset>}
 </section>;
}
