import {Download,FileText,FileImage,X} from 'lucide-react';
import {useState} from 'react';
import {api} from './api';
import {readComposerFile} from './read-composer-file';
import {inlineFileBytes,mailFileProblem,type CardSummary,type SelectedFile} from '../../../src/protocol/aimp-mail-files';
import type {TaskAccess} from '../../../src/protocol/aimp-task-access';
import type {AimpProgress} from '../../../src/protocol/aimp-network';
import './aimp-mail-files.css';

type Row={name:string;bytes:number};
export type DraftFile=Row&SelectedFile;
export const mailId=()=>crypto.randomUUID().replaceAll('-','');
export const needsCard=(items:Row[])=>items.reduce((sum,f)=>sum+f.bytes,0)>inlineFileBytes;
export function messageBody(body:string,items:Row[]){
 return body.trim()||!items.length?body:'请查收附件：'+items.map(f=>f.name).join('、');
}
export async function addFiles(previous:DraftFile[],files:File[]){
 const rows=files.map(f=>({name:f.name,bytes:f.size}));
 if(rows.some(row=>row.name==='AIMP-receive.json'))return {issue:'这是临时接收卡的保留文件名，请重命名后再选择。'};
 const issue=mailFileProblem([...previous,...rows]);
 if(issue)return {issue};
 try{
  const items=await Promise.all(files.map(async(f,i)=>({...rows[i]!,data:await readComposerFile(f)})));
  return {items:[...previous,...items]};
 }catch{return {issue:'无法读取文件，请重新选择。'};}
}

export function fileAccessIssue(route?:TaskAccess){
 if(!route)return '暂时无法核对文件收发权限，请刷新联系人。';
 if(route.linked)return '关联账号需要双向 L3，请先在 AIMP 设置中核对连接。';
 if(route.pending)return '请先处理待确认的授权，文件收发需要双向 L2。';
 if(!route.inbound)return '请先向对方共享当前 Agent，文件收发需要双向 L2。';
 if(route.canPair)return '文件收发需要双向 L2，可在这里申请，双方确认后生效。';
 if(route.outbound&&route.outbound.tier>='L2')
  return '你已有发送权限。请对方申请访问你的 Agent，再由你确认 L2 接收权限。';
 return '请向对方申请 L2 发送权限，双方均达到 L2 后可发送文件。';
}

export function fileProblem(reason:unknown){
 const detail=String(reason);
 if(detail.includes('aimp_permission_required'))return '文件需要双方授予 L2 或更高权限，请核对收发权限。';
 if(detail.includes('aimp_stale')||detail.includes('aimp_contact_changed'))return '收件人或授权已变更，请重新核对。';
 if(detail.includes('aimp_file_sensitive'))return '文件名或文本中可能有凭据，已阻止发送。请移除敏感内容后重新选择。';
 if(detail.includes('aimp_file_busy'))return '已有临时接收通道，请先关闭。';
 if(detail.includes('aimp_receive_card_required'))return '接收卡已失效，请对方重新开启临时接收。';
 if(detail.includes('aimp_file_already_submitted'))return '附件已提交过，请先核对投递记录，勿重复发送。';
 if(detail.includes('aimp_file_envelope_limit'))return '正文和附件合计超过消息容量，请缩短正文或使用直传。';
 if(detail.includes('aimp_invalid_attachments'))return '附件格式不支持或内容已变化，请重新选择。';
 if(detail.includes('aimp_reply_unsupported'))return '原消息已失效，不再接受这次回信。';
 return '文件操作结果未确认，请先核对，勿重复发送。';
}
export function outcome(result:AimpProgress){
 const ready=result.transfers?.filter(t=>t.state==='received').length??0;
 const hint=ready?('对方已签收 '+ready+' 个文件。'):'';
 if(result.attachmentStatus==='unknown')return hint+'投递结果未确认，请先核对，勿重发文件。';
 if(result.attachmentStatus==='rejected')return hint+(result.transfers?'直传未完成，请核对双方设备、接收时间和网络。':'附件被拒绝，请核对共享权限。');
 if(result.attachmentStatus==='sent'&&(!result.last||result.last.status==='rejected'||result.last.status==='expired'))
  return '附件已提交，文字回信未确认送达。请只核对文字，勿重发文件。';
 return '';
}

function size(bytes:number){
 return bytes>=1048576?(bytes/1048576).toFixed(1)+' MB':bytes>=1024?Math.ceil(bytes/1024)+' KB':bytes+' B';
}

export function MailFiles({items,remove,mail,disabled=false}:{items:(Row&{sha256?:string})[];remove?:(index:number)=>void;mail?:string;disabled?:boolean}){
 const [busy,setBusy]=useState(false),[feedback,setFeedback]=useState('');
 async function save(name:string,sha256:string){
  if(!mail||busy)return;
  setBusy(true);setFeedback('');
  try{
   const {saved}=await api.saveAimpAttachment({mail,name,sha256});
   if(saved)setFeedback('已保存 '+name);
  }catch{setFeedback('未能保存，请重试或另选文件名。');}
  finally{setBusy(false);}
 }
 if(!items.length)return null;
 return <div className="aimp-files" role="group" aria-label={remove?'待发送附件':'消息附件'}>
  {items.map(({name,bytes,sha256},index)=>{
   const Icon=/\.(png|jpe?g|webp|gif)$/i.test(name)?FileImage:FileText;
   return <div key={name} className="aimp-file">
    <Icon size={18} aria-hidden="true"/>
    <bdi title={name}>{name}</bdi><span>{size(bytes)}</span>
    {remove&&<button type="button" className="icon-button" disabled={disabled} aria-label={'移除 '+name} onClick={()=>remove(index)}><X size={15}/></button>}
    {mail&&sha256&&<button type="button" className="icon-button" disabled={busy} title="另存为" aria-label={'保存 '+name} onClick={()=>void save(name,sha256)}><Download size={16}/></button>}
   </div>;
  })}
  {feedback&&<span role="status">{feedback}</span>}
 </div>;
}

export function ReceivePrompt({peer,busy,close,allow}:{peer:string;busy:boolean;close:()=>void;allow:()=>void}){
 return <section className="aimp-access-card" aria-label="允许临时接收">
  <strong>允许 <bdi>{peer}</bdi> 向这台设备传文件？</strong>
  <p>接收通道将在 10 分钟后关闭。对方会收到包含本机内网地址和临时证书的签名接收卡，仅可通过本机、局域网或 Tailscale 直传。文件保存在应用内，不会自动打开。</p>
  <div className="aimp-actions">
   <button type="button" className="text-button" disabled={busy} onClick={close}>取消</button>
   <button type="button" className="primary" disabled={busy} onClick={allow}>允许接收 10 分钟</button>
  </div>
 </section>;
}
export function Receiving({item,stop,busy}:{item:CardSummary;stop:()=>void;busy:boolean}){
 return <div role="status" className="aimp-card-note">已允许 {item.peer} 直传文件，至 {new Date(item.expires).toLocaleTimeString()}
  <button className="text-button" type="button" disabled={busy} onClick={stop}>停止接收</button>
 </div>;
}
