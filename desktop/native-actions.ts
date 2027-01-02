import {readSelectedPlugin} from './plugin-file.js';
import {readOntologySnapshot} from './ontology-snapshot.js';
import {writeSourceConfig} from './ontology-source-config.js';
import {messageHtmlOpener} from './message-html-window.js';
import {webLinkUrl} from '../src/protocol/web-link.js';
import {computerPermissionSettingsUrl} from './computer-permissions.js';
import {clipboardPaste} from './clipboard-files.js';
import {createHash,randomBytes} from 'node:crypto';
import {mailFileName,maxMailFileBytes} from '../src/protocol/aimp-mail-files.js';
import {messageDisplayText,attachmentMessageView} from '../src/protocol/message-attachments.js';
import {parseSystemVoices} from './system-voices.js';
import {promisify} from 'node:util';
import {app,clipboard,dialog,shell,nativeImage,type BrowserWindow} from 'electron';
import {execFile,spawn,type ChildProcess} from 'node:child_process';
import {writeFile} from 'node:fs/promises';
import {hostRequest} from '../src/service/client.js';
import {dirname,isAbsolute,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {record,fields,KTeamError} from '../src/errors.js';
import {artifactDownloadIdentity,artifactLocationRoute} from '../src/protocol/artifact-download.js';
import {artifactSaveName,saveArtifact} from './artifact-download.js';

/** File locations and canonical speech content stay in main; renderer supplies only Room IDs. */
export function nativeActions(root:string,getWindow:()=>BrowserWindow|undefined){
 let speech:ChildProcess|undefined,speakingId:string|undefined;
 let savingArtifact=false,pickingSnapshot=false,pickingStorage=false,pickingPlugin=false;
 const fail=(code:string):never=>{throw Object.assign(Error(code),{code});};
 const field=(value:unknown)=>typeof value==='string'&&value.length>0&&value.length<=256?value:fail('invalid_input');
 const scope=(input:any)=>'/v1/teams/'+encodeURIComponent(field(input?.roomId));
 const stop=async()=>{const old=speech;if(old&&old.exitCode===null&&old.signalCode===null){old.kill('SIGTERM');await Promise.race([new Promise<void>(resolve=>old.once('close',()=>resolve())),new Promise<void>(resolve=>setTimeout(resolve,1500))]);if(old.exitCode===null&&old.signalCode===null)fail('speech_stop_unconfirmed');}speech=undefined;speakingId=undefined;return {ok:true};};
 const voiceSettings=async()=>{const value=await hostRequest(root,'kteam-main','/v1/app/integrations');return (value.settings as any).voice;};
 const speak=async(text:string,id:string)=>{if(process.platform!=='darwin')fail('speech_unavailable');const config=await voiceSettings();await stop();const child=spawn('/usr/bin/say',[...(config.voice?['-v',config.voice]:[]),'-r',String(config.rate),'--',text.slice(0,32768)],{stdio:'ignore'});await new Promise<void>((resolve,reject)=>{child.once('spawn',resolve);child.once('error',()=>reject(Object.assign(Error('speech_unavailable'),{code:'speech_unavailable'})));});speech=child;speakingId=id;child.once('close',()=>{if(speech===child){speech=undefined;speakingId=undefined;}});return {ok:true,speakingId};};
 return {
  exportOntologySource:async(input:unknown)=>{
   const win=getWindow();
   if(!win||win.isDestroyed()||pickingSnapshot)return {created:false};
   const {label}=record(input);
   if(typeof label!=='string'||!label.trim()||label.length>48||/[\p{Cc}\p{Cf}<>]/u.test(label))throw new KTeamError('ontology_invalid_input');
   pickingSnapshot=true;
   try{
    const choice=await dialog.showSaveDialog(win,{title:'保存「'+label.trim()+'」的写入凭据',
     message:'配置包含专用密钥，仅导入可信的本机 MCP 客户端。它可以提交候选关系，不能读取知识或发布口径。',
     defaultPath:'kteam-source.json',buttonLabel:'创建并保存',filters:[{name:'MCP 配置',extensions:['json']}]});
    if(choice.canceled||!choice.filePath||win.isDestroyed()||getWindow()!==win)return {created:false};
    return await writeSourceConfig(root,choice.filePath,label.trim(),process.execPath,process.resourcesPath);
   }finally{pickingSnapshot=false;}
  },
  saveAimpAttachment:async(input:unknown)=>{
   const args=record(input),win=getWindow();
   const direct='mail' in args;
   fields(args,direct?['mail','name','sha256']:['job','id']);
   if(!win||win.isDestroyed()||savingArtifact)return {saved:false};
   savingArtifact=true;
   try{
    const result=await hostRequest(root,'kteam-main',direct?'/v1/aimp-network/mail-copy':'/v1/aimp-network/attachment-copy',args);
    if(typeof result.name!=='string'||typeof result.data!=='string'||win.isDestroyed()||getWindow()!==win||
       (direct?(!mailFileName(result.name)||result.name!==args.name||result.sha256!==args.sha256||result.data.length>6*1024*1024):
         (!/^资料-[KAB]\.(csv|png|txt|md|json)$/.test(result.name)||result.data.length>1400000)))return fail('aimp_invalid_attachments');
    const bytes=Buffer.from(result.data,'base64');
    if(direct&&(bytes.length>maxMailFileBytes||createHash('sha256').update(bytes).digest('hex')!==args.sha256))return fail('aimp_invalid_attachments');
    const choice=await dialog.showSaveDialog(win,{title:'保存已验证的附件',defaultPath:result.name});
    if(choice.canceled||!choice.filePath||win.isDestroyed()||getWindow()!==win)return {saved:false};
    const extension=result.name.slice(result.name.lastIndexOf('.'));
    if(!choice.filePath.toLowerCase().endsWith(extension.toLowerCase()))return fail('aimp_invalid_attachments');
    await writeFile(choice.filePath,bytes,{flag:'wx',mode:0o600});
    return {saved:true};
   }finally{savingArtifact=false;}
  },
  configureAimpStorage:async()=>{
   const win=getWindow();
   if(!win||win.isDestroyed()||pickingStorage)return null;
   pickingStorage=true;
   try{
    const {revision}=await hostRequest(root,'kteam-main','/v1/aimp-network');
    const choice=await dialog.showOpenDialog(win,{title:'导入 R2 配置，仅在本机加密保存',properties:['openFile'],
      filters:[{name:'R2 配置',extensions:['json']}],buttonLabel:'加密导入'});
    if(choice.canceled||choice.filePaths.length!==1||win.isDestroyed()||getWindow()!==win)return null;
    const result=await hostRequest(root,'kteam-main','/v1/aimp-network/attachment-storage',{path:choice.filePaths[0],revision});
    return {configured:result.configured===true};
   }catch{return fail('aimp_storage_locked');}
   finally{pickingStorage=false;}
  },
  pickPluginManifest:async(kind:'team'|'rows'|'shortcut'='shortcut')=>{
   const win=getWindow();
   if(!win||win.isDestroyed()||pickingPlugin)return null;
   pickingPlugin=true;
   try{
    const [name,buttonLabel]=kind==='shortcut'?['快捷指令','预览指令']:kind==='team'?['团队插件','预览插件']:['插件数据','读取数据'];
    const choice=await dialog.showOpenDialog(win,{title:'选择'+name+'文件',properties:['openFile'],
     filters:[{name:'KTeam '+name,extensions:kind==='team'?['kteam','json']:['json']}],buttonLabel});
    if(choice.canceled||choice.filePaths.length!==1||win.isDestroyed()||getWindow()!==win)return null;
    const manifest=await readSelectedPlugin(choice.filePaths[0]!,kind);
    return win.isDestroyed()||getWindow()!==win?null:manifest;
   }finally{pickingPlugin=false;}
  },
  openOntologySnapshot:async()=>{
   const win=getWindow();
   if(!win||win.isDestroyed()||pickingSnapshot)return null;
   pickingSnapshot=true;
   try{
    const choice=await dialog.showOpenDialog(win,{title:'打开本体星云快照',properties:['openFile'],
     filters:[{name:'本体星云',extensions:['json']}]});
    if(choice.canceled||choice.filePaths.length!==1||win.isDestroyed()||getWindow()!==win)return null;
    return await readOntologySnapshot(choice.filePaths[0]!);
   }catch{return fail('ontology_snapshot_invalid');}
   finally{pickingSnapshot=false;}
  },
  openMessageHtml:messageHtmlOpener(root,getWindow),
  openArtifactFolder:async(input:unknown)=>{
   const source=artifactDownloadIdentity(input);
   const {path}=await hostRequest(root,'kteam-main',artifactLocationRoute,source);
   if(typeof path!=='string'||!isAbsolute(path))throw new KTeamError('artifact_folder_open_failed');
   const error=await shell.openPath(dirname(path));
   if(error)fail('artifact_folder_open_failed');
   return {ok:true};
  },
  downloadArtifact:async(input:unknown)=>{
   const source=artifactDownloadIdentity(input);
   const window=getWindow();
   if(!window)fail('desktop_window_closed');
   if(savingArtifact)fail('artifact_download_busy');
   savingArtifact=true;
   try{
    return await saveArtifact(root,source,async name=>{
     const saved=await dialog.showSaveDialog(window!,{
      title:'下载产物',buttonLabel:'保存',defaultPath:join(app.getPath('downloads'),artifactSaveName(name)),
      properties:['createDirectory','showOverwriteConfirmation'],
     });
     return saved.canceled?undefined:saved.filePath;
    });
   }finally{savingArtifact=false;}
  },
  previewMessageAttachment:async(input:any)=>{const value=record(input);fields(value,['roomId','messageId','fileId','variant']);if(value.variant!==undefined&&!['thumbnail','full'].includes(String(value.variant)))fail('attachment_invalid');const result=await hostRequest(root,'kteam-main','/v1/composer-attachments/preview',{roomId:field(value.roomId),messageId:field(value.messageId),fileId:field(value.fileId)});if(value.variant==='thumbnail'&&result.image){const image=result.image as any,bitmap=nativeImage.createFromBuffer(Buffer.from(image.base64,'base64'));if(bitmap.isEmpty())fail('attachment_image_invalid');const size=bitmap.getSize(),scale=Math.min(1,480/size.width,360/size.height),thumbnail=bitmap.resize({width:Math.max(1,Math.round(size.width*scale)),height:Math.max(1,Math.round(size.height*scale)),quality:'good'});return {...result,image:{mediaType:'image/png',base64:thumbnail.toPNG().toString('base64')}};}return result;},
  copyMobileInvitation:async(input:unknown)=>{const value=record(input);fields(value,['link']);if(typeof value.link!=='string'||value.link.length>32768)fail('invalid_input');let url:URL;try{url=new URL(value.link as string);}catch{fail('invalid_input');}if(url!.protocol!=='kteam:'||url!.hostname!=='pair'||!url!.searchParams.get('data'))fail('invalid_input');await clipboard.writeText(value.link as string);return {ok:true};},
  openWebLink:async(input:unknown)=>{const value=record(input);fields(value,['url']);const url=webLinkUrl(value.url);if(!url)fail('web_link_invalid');await shell.openExternal(url!);return {ok:true};},
  openComputerPermissionSettings:async(input:unknown)=>{await shell.openExternal(computerPermissionSettingsUrl(input));return {ok:true};},
  pasteAttachments:async(input:any)=>{const value=record(input);fields(value,['roomId','allowFiles']);if(value.allowFiles!==undefined&&typeof value.allowFiles!=='boolean')fail('invalid_input');const roomId=field(value.roomId),view=await hostRequest(root,'kteam-main','/v1/composer-attachments?roomId='+encodeURIComponent(roomId));
   const {files,directories}=await clipboard.read().then(items=>clipboardPaste(items,process.platform,!!view.canAttach&&value.allowFiles!==false)).catch(error=>{
    if(error instanceof KTeamError)throw error;
    return fail('clipboard_read_failed');
   });
   const duplicates:string[]=[];let count=0;
   for(const file of files){
    const result=await hostRequest(root,'kteam-main','/v1/composer-attachments/upload',{roomId,id:'upload_'+randomBytes(16).toString('hex'),...file}) as {duplicateOf?:string;upload?:unknown};
    if(result.duplicateOf)duplicates.push(result.duplicateOf);
    else if(result.upload)count++;
   }
   return {ok:true,count,directories,duplicates};
  },
  openMemberWorkspace:async(input:any)=>{const value=record(input);fields(value,['botId','roomId','expectedProfileRevision']);if(!Number.isSafeInteger(value.expectedProfileRevision))fail('member_workspace_changed');const result=await hostRequest(root,'kteam-main','/v1/member-workspace/folder?botId='+encodeURIComponent(field(value.botId))+'&roomId='+encodeURIComponent(field(value.roomId))+'&expectedProfileRevision='+String(value.expectedProfileRevision));const error=await shell.openPath(String(result.path));if(error)fail('member_workspace_unavailable');return {ok:true};},
  voiceOptions:async()=>{if(process.platform!=='darwin')return {ok:true,voices:[],available:false};const result=await promisify(execFile)('/usr/bin/say',['-v','?'],{timeout:5000,maxBuffer:512*1024});return {ok:true,available:true,voices:parseSystemVoices(result.stdout)};},
  previewVoice:async()=>speak('你好，我是小K，准备和你一起工作。','settings-preview'),
  openSettingsLocation:async(input:any)=>{const value=record(input);fields(value,['location']);const config=process.env.KTEAM_MODEL_CONFIG_DIR??join(root,'runtime');const locations:Record<string,string>={data:root,config,skills:join(config,'skills'),logs:join(root,'host.log')};if(typeof value.location!=='string'||!Object.hasOwn(locations,value.location))fail('desktop_location_forbidden');const error=await shell.openPath(locations[value.location as string]!);if(error)fail('desktop_location_unavailable');return {ok:true};},
  openGeneratedFile:async(input:any)=>{const value=record(input);fields(value,['roomId','toolCallId','target']);if(value.target!==undefined&&!['browser','system'].includes(value.target as string))fail('invalid_input');const result=await hostRequest(root,'kteam-main',scope(value)+'/generated-file-open?toolCallId='+encodeURIComponent(field(value.toolCallId)));if(value.target==='browser'){const browser=process.platform==='linux'?undefined:await app.getApplicationInfoForProtocol('https://');if(process.platform==='darwin')await promisify(execFile)('/usr/bin/open',['-a',browser!.path,String(result.path)]);else if(process.platform==='win32'){const child=spawn(browser!.path,[pathToFileURL(String(result.path)).href],{detached:true,stdio:'ignore'});await new Promise<void>((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});child.unref();}else await shell.openExternal(pathToFileURL(String(result.path)).href);}else{const error=await shell.openPath(String(result.path));if(error)fail('generated_file_open_failed');}return {ok:true};},
  openLibrary:async(input:any)=>{const value=await hostRequest(root,'kteam-main',scope(input)+'/library-open?fileId='+encodeURIComponent(field(input.fileId)));const error=await shell.openPath(String(value.path));if(error)fail('library_open_failed');return {ok:true};},
  readAloud:async(input:any)=>{const value=await hostRequest(root,'kteam-main',scope(input)+'/message?messageId='+encodeURIComponent(field(input.messageId))),message=value.message as any;if(typeof message?.text!=='string'||!message.text.trim())fail('speech_unavailable');const payload=attachmentMessageView(message),spoken=messageDisplayText(message)+(payload?'\n'+payload.attachments.map(file=>file.name).join('\n'):'');return speak(spoken,message.messageId);},
  stopSpeech:stop,
  speechStatus:async()=>({ok:true,speakingId:speech?speakingId:null}),
  chooseWorkspace:async()=>{const window=getWindow();if(!window)fail('desktop_window_closed');const value=await dialog.showOpenDialog(window!,{title:'选择工作目录',properties:['openDirectory']});return {ok:true,cancelled:value.canceled,path:value.canceled?null:value.filePaths[0]};},
  exportConversation:async(input:any)=>{const route=scope(input),initial=await hostRequest(root,'kteam-main',route+'/shared');void initial;const window=getWindow();if(!window)fail('desktop_window_closed');const saved=await dialog.showSaveDialog(window!,{title:'导出会话',defaultPath:'KTeam-会话.md',filters:[{name:'Markdown',extensions:['md']}]});if(saved.canceled||!saved.filePath)return {ok:true,cancelled:true};const user=await hostRequest(root,'kteam-main','/v1/app/preferences'),displayName=(user.preferences as any).displayName??'我';const output=['# KTeam 会话\n'];let after=0,complete=false;for(let i=0;i<100;i++){const result=await hostRequest(root,'kteam-main',route+'/messages?after='+after+'&limit=100'),messages=result.messages as any[];for(const m of messages){output.push('## '+(m.sender?.kind==='user'?displayName:m.sender?.logicalAgentId??'Bot')+' · '+(m.createdAt??'')+'\n\n'+(m.replyToMessageId?'> 回复 '+m.replyToMessageId+'\n\n':'')+messageDisplayText(m)+(attachmentMessageView(m)?'\n\n'+attachmentMessageView(m)!.attachments.map(file=>'[file] '+file.name+' ('+file.bytes+' bytes)').join('\n'):'')+'\n');after=Math.max(after,m.roomSequence);}if(messages.length<100){complete=true;break;}}if(!complete)fail('conversation_export_limit');await hostRequest(root,'kteam-main',route+'/shared');await writeFile(saved.filePath,output.join('\n'),{mode:0o600});return {ok:true,cancelled:false};},
 };
}
