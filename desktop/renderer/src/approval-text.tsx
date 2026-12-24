import {approvalInvisibleWarning,approvalTextTokens,hasApprovalControl} from '../../../src/protocol/approval-invisible-chars';

export function approvalText(value:string){
 if(!hasApprovalControl(value))return value;
 return approvalTextTokens(value).map((token,index)=>{
  if(token.kind==='text')return token.text;
  const title='隐藏或方向控制字符 '+token.label;
  return <mark key={index} className="approval-control" title={title} aria-label={title}>{token.label}</mark>;
 });
}

export function ApprovalControlWarning(){
 return <p className="approval-warning approval-control-warning" role="alert">{approvalInvisibleWarning}</p>;
}
