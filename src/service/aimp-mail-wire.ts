import {fields,KTeamError,record} from '../errors.js';
import {attachmentImageType} from '../protocol/message-attachments.js';
import {inlineFileBytes,mailFileProblem,maxMailFiles,type FileEnvelope,type FileFields,type MailFile} from '../protocol/aimp-mail-files.js';
import {hash,hex32,hex64} from '../vendor/aimp-attachments/contract.js';
import {decodeLibraryUpload} from './conversation.js';
import {redactSecrets} from '../../runtime-core/src/shared/stream-safety/redact.js';

export type Content=MailFile&{data:string;media:string};
export type FileBatch={id:string;files:Content[];card?:string};
export const fileError=()=>new KTeamError('aimp_invalid_attachments');
export function metadata({name,bytes,sha256}:MailFile):MailFile{return {name,bytes,sha256};}

const types:Record<string,string>={
 txt:'text/plain',md:'text/markdown',html:'text/html',log:'text/plain',csv:'text/csv',json:'application/json',
 pdf:'application/pdf',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
 xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
 pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation'
};

function content(value:unknown,outgoing:boolean):Content{
 const {bytes,name,extension}=decodeLibraryUpload(value);
 const media=attachmentImageType(extension)??types[extension];
 if(!media||name!==record(value).name||mailFileProblem([{name,bytes:bytes.length}]))throw fileError();
 if(outgoing){
  const suspect=(body:string)=>{
   const result=redactSecrets(body);
   return result.redacted||result.warnings.length>0||/-----BEGIN [^\n]*PRIVATE KEY|(?:^|[\s"'])(?:api[_-]?key|secret|token|authorization|password)["']?\s*[:=]\s*\S/i.test(body);
  };
  if(suspect(name))throw new KTeamError('aimp_file_sensitive');
  if(media.startsWith('text/')||extension==='json'){
   let decoded:string;
   try{decoded=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw fileError();}
   if(suspect(decoded))throw new KTeamError('aimp_file_sensitive');
  }
 }
 return {name,bytes:bytes.length,sha256:hash(bytes),data:bytes.toString('base64'),media};
}

export function batch(value:unknown):FileBatch{
 const {id,items,card}=record(value);
 fields(record(value),['id','items','card']);
 if(!hex32(id)||!Array.isArray(items)||!items.length||items.length>maxMailFiles||card!==undefined&&!hex64(card))throw fileError();
 const files=items.map(v=>content(v,true));
 if(mailFileProblem(files))throw fileError();
 if(!card&&files.reduce((n,f)=>n+f.bytes,0)>inlineFileBytes)throw new KTeamError('aimp_receive_card_required',409);
 return {id,files,...(card?{card}:{})};
}

export function inlineFields(files:Content[]):FileFields{
 return {inline_attachments:files.map(({name,data,bytes,sha256,media}):FileEnvelope=>
  ({name,media_type:media,content_b64:data,byte_length:bytes,sha256}))};
}

export function receivedInline(value:unknown){
 if(!Array.isArray(value)||!value.length||value.length>maxMailFiles)throw fileError();
 const files=value.map(item=>{
  const row=record(item);
  fields(row,['name','media_type','content_b64','sha256','byte_length']);
  const file=content({name:row.name,data:row.content_b64},false);
  if(!hex64(row.sha256)||row.sha256!==file.sha256||row.byte_length!==undefined&&row.byte_length!==file.bytes||
    row.media_type!==file.media&&row.media_type!=='application/octet-stream'&&
    !(row.media_type==='text/plain'&&file.media.startsWith('text/')))throw fileError();
  return file;
 });
 if(mailFileProblem(files))throw fileError();
 return files;
}
