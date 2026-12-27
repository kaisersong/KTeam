import {useEffect,useState} from 'react';
import type {NetworkContact,OwnerChange,PairCode,RuleConfig,RuleTarget,RuleView} from '../../../src/protocol/aimp-network';
import {ruleLabels} from './aimp-feedback';

export function ownerError(reason:string){
 if(reason.includes('owner_link_code_invalid'))return '配对码错误。请在发起账号核对，连续五次错误将失效。';
 if(reason.includes('owner_link_unavailable'))return '请确认两个账号已互为好友，并分别完成邮箱验证。';
 if(reason.includes('owner_link_state_changed'))return '关联状态已变化或配对码已过期，请刷新后核对。';
 return '未能确认关联状态，请刷新后核对两个账号。';
}

export function OwnerControl({person,self,busy,pair,apply}:{
 person:NetworkContact;self:string;busy:boolean;pair?:PairCode;apply:(change:OwnerChange)=>void;
}){
 const [confirm,setConfirm]=useState(false);
 const [code,setCode]=useState('');
 const {ownerLink:link,handle}=person;
 const active=link?.status==='active';
 const received=link?.status==='pending'&&link.requester!==self;
 const issued=link?.status==='pending'&&link.requester===self;
 const [expired,setExpired]=useState(false);
 useEffect(()=>{
  const until=link?.expires;
  if(!until)return;
  const timeout=setTimeout(()=>setExpired(true),Math.max(0,until-Date.now()));
  return ()=>clearTimeout(timeout);
 },[link?.expires]);
 if(person.own)return <div className="aimp-owner-line">我的其他 Agent · 同账号默认 L3</div>;
 function send(change:OwnerChange){setCode('');setConfirm(false);apply(change);}
 return <div className="aimp-owner-line">
  {(!link||active)&&<div className="aimp-row">
   <span className="aimp-grow">{active?'已关联本人账号 · 已共享 Agent 双向 L3':'如果这也是你的账号，可在两端确认关联。'}</span>
   <button type="button" className="secondary" disabled={busy} aria-label={(active?'解除本人关联':'关联本人账号')+' · @'+handle}
    onClick={()=>setConfirm(true)}>{active?'解除本人关联':'关联本人账号'}</button>
  </div>}
  {confirm&&(!link||active)&&<div className="aimp-auto-confirm">
   <div>{active?'解除后恢复原有权限。绑定本次关联的自动处理规则将停止。':
    '仅限本人控制的两个已验证账号。确认后，请在另一账号输入配对码。已共享的 Agent 将获得双向 L3，执行请求仍需本机审批。'}</div>
   <div className="aimp-row">
    <button type="button" className="primary" disabled={busy}
     onClick={()=>send(link?{action:'revoke',id:link.id}:{action:'request',peer:handle})}>{active?'确认解除关联':'确认生成配对码'}</button>
    <button type="button" className="secondary" disabled={busy} onClick={()=>setConfirm(false)}>取消</button>
   </div>
  </div>}
  {link&&issued&&<div className="aimp-auto-confirm">
   {expired?'配对码已过期。':pair?.id===link.id&&pair.peer===handle?<div>
    仅在你自己的 @{handle} 账号输入，切勿发给他人。有效至 {new Date(pair.expires).toLocaleTimeString()}。
    <strong className="aimp-code" tabIndex={0}>{pair.code}</strong>
   </div>:'等待另一账号输入配对码。配对码仅显示一次，如已丢失请撤回后重新生成。'}
   <button type="button" disabled={busy} className="secondary" onClick={()=>send({action:'withdraw',id:link.id})}>撤回关联申请</button>
  </div>}
  {link&&received&&<div className="aimp-auto-confirm">
   <div>{expired?'配对码已过期。':'仅在 @'+handle+' 也属于你时输入配对码。确认后已共享的 Agent 获得双向 L3，执行请求仍需本机审批。'}</div>
   <div className="aimp-row">
    <input type="password" autoComplete="off" aria-label={'本人账号配对码 · @'+handle} placeholder="12 位配对码" maxLength={12}
     disabled={expired||busy} value={code} onChange={e=>setCode(e.target.value.toLowerCase().trim())}/>
    <button type="button" disabled={busy||expired||!/^[a-f0-9]{12}$/.test(code)} className="primary"
     onClick={()=>send({action:'accept',id:link.id,code})}>确认关联本人账号</button>
    <button type="button" disabled={busy} className="secondary" onClick={()=>send({action:'decline',id:link.id})}>拒绝关联</button>
   </div>
  </div>}
 </div>;
}

export function RuleControl({address,rule,busy,apply}:{
 address:string;rule?:RuleView;busy:boolean;apply:(config:RuleConfig)=>void;
}){
 const [open,setOpen]=useState(false);
 const [selected,select]=useState<RuleTarget>(rule?.target??'assistant');
 const [keyword,setKeyword]=useState(rule?.keyword??'');
 const [url,setUrl]=useState(''),[secret,setSecret]=useState('');
 const webhook=selected==='webhook';
 function close(){
  setOpen(false);setUrl('');setSecret('');setKeyword(rule?.keyword??'');select(rule?.target??'assistant');
 }
 function save(){
  const match=keyword.trim()?{keyword:keyword.trim()}:{};
  const config:RuleConfig=selected==='webhook'?{target:selected,url:url.trim(),secret,...match}:{target:selected,...match};
  close();
  apply(config);
 }
 return <>
  <button type="button" className="aimp-text aimp-rule-button" aria-expanded={open} aria-label={'自动处理规则 · '+address}
   disabled={busy} onClick={()=>open?close():setOpen(true)}>{open?'收起规则':'自动处理规则'}</button>
  {open&&<div className="aimp-auto-confirm aimp-rule" role="group" aria-label="编辑自动处理规则">
   <strong>收到 <bdi>{address}</bdi> 的任务提案时</strong>
   <div className="aimp-row">
    {(Object.keys(ruleLabels) as RuleTarget[]).map(key=><button type="button" className="secondary" key={key} disabled={busy} aria-pressed={selected===key}
     onClick={()=>{select(key);setUrl('');setSecret('');}}>{ruleLabels[key]}</button>)}
   </div>
   <label>正文包含<input className="aimp-grow" aria-label="提案关键词" type="text" maxLength={80} value={keyword} disabled={busy}
    placeholder="留空匹配所有提案，区分大小写" onChange={e=>setKeyword(e.target.value)}/></label>
   {webhook&&<>
    <label>接收地址<input className="aimp-grow" aria-label="Webhook 接收地址" type="url" value={url} autoComplete="off" disabled={busy}
     placeholder="https://example.org/tasks" maxLength={2048} onChange={e=>setUrl(e.target.value)}/></label>
    <label>签名密钥<input className="aimp-grow" aria-label="Webhook 签名密钥" type="password" autoComplete="new-password" disabled={busy}
     value={secret} placeholder="24 至 256 位可打印 ASCII 字符，不含空格" maxLength={256} onChange={e=>setSecret(e.target.value)}/></label>
    <div>仅限公网 HTTPS 或本机 http://127.0.0.1 加端口。接收方将获得任务正文和会话标识。修改时需重新输入地址与密钥。</div>
   </>}
   <div className="aimp-rule-note">仅处理今后收到并通过验签的纯文字提案。{selected==='assistant'?'小K将直接处理':('小K将把正文转交给 '+ruleLabels[selected]+' 处理')}，自动回传到原会话。聊天、附件和执行请求不会触发。{rule?'保存后替换此来源的原规则。':''}</div>
   <div className="aimp-row">
    <button type="button" className="primary" disabled={busy||(webhook&&(!url.trim()||!/^[!-~]{24,256}$/.test(secret)))} onClick={save}>确认保存并开启</button>
    <button type="button" className="secondary" disabled={busy} onClick={close}>取消</button>
   </div>
  </div>}
 </>;
}
