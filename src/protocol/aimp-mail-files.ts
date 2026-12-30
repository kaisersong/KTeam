// The 256 KiB Relay limit includes the signed envelope, body and base64 expansion.
export const inlineFileBytes=176*1024;
export const maxMailFileBytes=4*1024*1024;
export const maxMailFiles=4;
export type MailFile={name:string;bytes:number;sha256:string};
export type SelectedFile={name:string;data:string};
export type MailUpload={id:string;items:SelectedFile[];card?:string};
export type FileReceipt={state:'received'|'unknown'|'blocked';name:string;route?:string;id?:string};
export type FileEnvelope={name:string;media_type:string;content_b64:string;sha256:string;byte_length?:number};
export type FileRef={ref:string;version:1;sha256:string;media_type:string};
export type FileFields={inline_attachments:FileEnvelope[]}|{artifacts:FileRef[]};
export type CardSummary={id:string;peer:string;expires:number};

export function mailFileName(name:string){
 return typeof name==='string'&&name.length>0&&name.length<=160&&name===name.trim()&&
  !/[\\/<>:"|?*\p{Cc}\p{Cf}\p{Cs}]/u.test(name)&&!name.startsWith('.')&&
  !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)&&
  /\.(?:md|txt|csv|json|log|html|pdf|docx|pptx|xlsx|png|jpg|jpeg|gif|webp)$/i.test(name);
}

export function mailFileProblem(items:{name:string;bytes:number}[]){
 if(items.length>maxMailFiles)return '一次最多发送 4 个文件。';
 if(items.some(f=>!mailFileName(f.name)))return '文件名或格式不支持，请选择常用文档或图片。';
 if(items.some(f=>!Number.isSafeInteger(f.bytes)||f.bytes<=0))return '不能发送空文件。';
 if(items.reduce((n,f)=>n+f.bytes,0)>maxMailFileBytes)return '附件合计不能超过 4 MB。';
 if(new Set(items.map(f=>f.name.normalize('NFC').toLowerCase())).size!==items.length)return '有同名文件，请先移除或重命名。';
 return '';
}
