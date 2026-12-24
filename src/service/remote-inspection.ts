import {homedir} from 'node:os';
import {join} from 'node:path';
import {lstatSync,readFileSync,realpathSync} from 'node:fs';
import {isIP} from 'node:net';
import {isSensitivePath} from '../../runtime-core/src/ai/permissions/sensitive-paths.js';

// An SSH alias, shell fragment or a directory grant is never a remote authority.
// The authenticated job supplies the principal. The request supplies only data.
function endpoint(alias:string){
 // Never invoke ssh -G. Even a configuration lookup could execute Match exec.
 const path=join(homedir(),'.ssh','config');
 try{
  const file=lstatSync(path);
  if(!file.isFile()||file.nlink!==1||file.size>65536||file.uid!==process.getuid?.()||file.mode&0o022||realpathSync(path)!==path)return;
  let found=false;
  const fields=new Map<string,string>();
  for(const raw of readFileSync(path,'utf8').split(/\r?\n/)){
   const [key,value,extra]=raw.trim().split(/\s+/);
   if(!key||key.startsWith('#'))continue;
   if(/^(host|match)$/i.test(key)){
    if(found)break;
    found=key.toLowerCase()==='host'&&value===alias&&!extra;
   }else if(found){
    if(extra||!value||!/^user$|^hostname$/i.test(key)||fields.has(key.toLowerCase()))return;
    fields.set(key.toLowerCase(),value);
   }
  }
  if(fields.size===2)return fields.get('user')+'@'+fields.get('hostname');
 }catch{return;}
}
export function remoteInspection(raw:string){
 const alias=/^kteam-inspect ([a-zA-Z][\w.-]{0,60}) /.exec(raw);
 const command=alias?'kteam-inspect '+endpoint(alias[1]!)+' '+raw.slice(alias[0].length):raw;
 const match=/^kteam-inspect ([a-zA-Z_][\w-]{0,31})@(\d{1,3}(?:\.\d{1,3}){3}) (linux|wsl)(?: (\/[\w./-]{1,240})(?: ([\w.-]{1,128}))?)?$/.exec(command);
 if(!match||!isIP(match[2]!))return;
 const [,user,ip,platform,directory,leaf]=match;
 const target=user+'@'+ip;
 if(directory&&(!/^\/(?:mnt\/[a-z]\/Temp|tmp|home\/[\w-]+|srv)\/[\w-]+/i.test(directory)||
     directory.split('/').slice(1).some(unsafe)))return;
 if(leaf&&(unsafe(leaf)||!artifact.test(leaf)))return;
 const scope=JSON.stringify([target,platform,directory??null]);
 const args=['-F','/dev/null','-T','-oBatchMode=yes','-oStrictHostKeyChecking=yes','-oUpdateHostKeys=no',
  '-oClearAllForwardings=yes','-oForwardAgent=no','-oConnectTimeout=6','-oPermitLocalCommand=no','-oControlMaster=no',
  '-oIdentityAgent=none','--',target,(platform==='wsl'?'wsl.exe -d Ubuntu -- ':'')+'/usr/bin/python3 -I -B -S -'];
 return {scope,target,platform,directory,leaf,command:'/usr/bin/ssh',args,env:{PATH:'/usr/bin:/bin',LC_ALL:'C'},
  stdin:'directory,leaf='+JSON.stringify([directory??'',leaf??''])+'\n'+worker};
}
const artifact=/\.(?:log|txt|csv|png|jpg|html|sha256)$/i;
function unsafe(s:string){
 return !/^[a-zA-Z0-9_-]/.test(s)||isSensitivePath(s.toLowerCase())||/secret|credential|password|token|passwd|private|keychain/i.test(s);
}

export function remoteShell(command:string){
 return /(?:^|[\s;|&()\/])(?:ssh|scp|sftp|rsync)(?:\s|$)/.test(command);
}

// This hint never decides whether a command may execute. The original remains unapproved.
export function canSuggestInspection(command:string){
 return remoteShell(command)&&!/\b(?:scp|sftp|rsync|mkdir|sudo|rm|mv|cp|chmod|tee|kill|start-process|set-content|out-file|bypass|synchronize)\b|(?:^|[^\d=])>\s*[^&/]|\.ssh\//im.test(command);
}
export const inspectionHint='未执行原始 SSH。只读巡检可用 bash 输入 kteam-inspect 主机 平台，主机填 SSH 别名或用户@IPv4，平台填 linux 或 wsl（Windows 的 Ubuntu），可追加一个绝对工作目录和一个文件名。仅采集系统、显卡、目录清单、校验和及限长日志。目标不明确或确需原命令时，原样再提交以申请单次确认。';

const worker=String.raw`
import os,sys,hashlib,stat,re,subprocess,shutil
print(os.uname())
print('cpu',os.cpu_count(),'disk',shutil.disk_usage('/'))
for line in open('/proc/meminfo'):
    if line.startswith(('MemTotal:','MemAvailable:')): print(line.strip())
for exe in ('/usr/lib/wsl/lib/nvidia-smi','/usr/bin/nvidia-smi'):
    if os.path.isfile(exe) and os.stat(exe).st_uid==0:
        subprocess.run([exe,'--query-gpu=name,driver_version,memory.total,memory.used,utilization.gpu','--format=csv'],timeout=5,env={'PATH':'/usr/bin:/bin'})
        break
if not directory: sys.exit()
flags=os.O_DIRECTORY|os.O_NOFOLLOW|os.O_RDONLY
fd=os.open('/',flags)
for part in directory.split('/')[1:]:
    nxt=os.open(part,flags,dir_fd=fd)
    os.close(fd)
    fd=nxt
if not leaf:
    with os.scandir(fd) as entries:
        for i,item in enumerate(entries):
            if i>=128: break
            if not re.fullmatch(r'[a-zA-Z0-9_-][\w.-]{0,127}\.(log|txt|csv|png|jpg|html|sha256)',item.name,re.I): continue
            if re.search('secret|credential|password|token|passwd|private|keychain',item.name,re.I): continue
            st=item.stat(follow_symlinks=False)
            if stat.S_ISREG(st.st_mode) and st.st_nlink==1: print(item.name,st.st_size,st.st_mtime_ns)
    sys.exit()
st=os.stat(leaf,dir_fd=fd,follow_symlinks=False)
if not stat.S_ISREG(st.st_mode) or st.st_nlink!=1 or st.st_size>16777216: sys.exit(2)
with os.fdopen(os.open(leaf,os.O_RDONLY|os.O_NONBLOCK|os.O_NOFOLLOW,dir_fd=fd),'rb') as f:
    actual=os.fstat(f.fileno())
    if not os.path.samestat(st,actual) or actual.st_nlink!=1: sys.exit(2)
    data=f.read(16777217)
    if len(data)>16777216: sys.exit(2)
    print('sha256',hashlib.sha256(data).hexdigest(),leaf)
    if leaf.lower().endswith(('.log','.txt','.csv','.sha256')): print(data[-16384:].decode('utf8','replace'))
`;

// Only an explicitly presented, completed interactive grant may seed the lease.
// Reused calls cannot extend its lifetime, even across a harness restart.
export function inspectionLease(row:any,request:any,now:number){
 if(!row.durable||row.toolName!=='bash'||row.decision!=='allow_once'||row.status!=='completed'||
    row.executionResult!=='completed'||row.customAsk||row.requireFreshApproval||request.customAsk||request.requireFreshApproval||
    !row.riskTags?.includes('remote-inspection')||!(row.decidedAt<=now&&now-row.decidedAt<600000&&row.expiresAt>now))return false;
 const fields=['jobId','roomId','botId','bindingRevision','profileRevision','modelFingerprint','permissionEpoch','cwd',
  'permissionFingerprint','settingsRevision','runtimeRevision','permissionRevision'];
 if(!fields.every(k=>row[k]!=null&&row[k]===request[k]))return false;
 const prior=remoteInspection(row.input.command);
 return !!prior&&prior.scope===row.inspectionScope&&prior.scope===remoteInspection(request.input.command)?.scope;
}
