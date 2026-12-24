import {hasApprovalControl} from '../../../src/protocol/approval-invisible-chars';
import {approvalText,ApprovalControlWarning} from './approval-text';
import {useState} from 'react';
import {mailApprovalCopy,mailApprovalFront,mailApprovalVisibleBody} from '../../../src/protocol/mail-approval-front';

/** Pending-send content on the approval card. Technical details stay separate. */
export function MailApprovalFront({toolName,display,embedded}:{toolName:string;display:unknown;embedded?:boolean}){
 const mail=mailApprovalFront(toolName,display);
 const [open,setOpen]=useState(false);
 if(!mail)return null;
 const full=open||!mail.expandable;
 return <div className="approval-mail" aria-label="待发送邮件">
  {!embedded&&[...mail.recipients,mail.originalFrom,mail.subject,mail.body].some(hasApprovalControl)&&<ApprovalControlWarning/>}
  <p className="approval-mail-label">{mailApprovalCopy.recipients}</p>
  <ul aria-label={mailApprovalCopy.recipients}>{mail.recipients.map((address,index)=><li key={index}><code>{approvalText(address)}</code></li>)}</ul>
  {mail.recipientSource==='reply-to'&&mail.originalFrom?<>
   <p className="approval-mail-label">{mailApprovalCopy.recipientSource}</p>
   <p className="approval-mail-note">{mailApprovalCopy.replyTo}</p>
   <p className="approval-mail-label">{mailApprovalCopy.originalFrom}</p>
   <p className="approval-mail-note"><code>{approvalText(mail.originalFrom)}</code></p>
  </>:null}
  <p className="approval-mail-label">{mailApprovalCopy.subject}</p>
  <p className="approval-mail-subject">{approvalText(mail.subject)}</p>
  <p className="approval-mail-label">{mailApprovalCopy.body}</p>
  <p className="approval-mail-body" data-mail-body={full?'full':'preview'}>{approvalText(mailApprovalVisibleBody(mail,open))}{full?null:<span aria-hidden="true">…</span>}</p>
  {mail.expandable&&<button type="button" className="text-button" aria-expanded={open} onClick={()=>setOpen(value=>!value)}>{open?mailApprovalCopy.collapse:mailApprovalCopy.expand}</button>}
 </div>;
}
