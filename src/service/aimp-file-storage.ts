import {createCipheriv,createDecipheriv,createPrivateKey,hkdfSync,randomBytes} from 'node:crypto';
import {closeSync,constants,existsSync,fstatSync,lstatSync,openSync,readFileSync} from 'node:fs';
import {isAbsolute,join} from 'node:path';
import {KTeamError} from '../errors.js';
import {writeFileAtomicallySync} from '../runtime/connector-files.js';
import {decodeConfig,probe,storage} from '../vendor/aimp-attachments/storage.js';
import {canonical,digest,type Config} from '../vendor/aimp-attachments/contract.js';
import type {AimpNetwork} from './aimp-network.js';

const blocked=()=>new KTeamError('aimp_storage_locked',403);
const domain='KTeam/AIMP/R2/v1';
function privateFile(file:string){
 const s=lstatSync(file);
 if(!s.isFile()||process.platform!=='win32'&&((s.mode&0o077)||s.uid!==process.getuid?.()))throw blocked();
}

// Protect a copied configuration without requiring desktop unlock prompts.
// The existing enrolled device private key remains the local trust boundary.
export class AimpFileStorage{
 constructor(private root:string,private network:Pick<AimpNetwork,'attachmentSession'>,private verify=probe){}
 private path(scope:string){return join(this.root,'aimp-storage',digest(scope)+'.enc');}
 configured(scope:string){
  try{
   privateFile(this.path(scope));
   return true;
  }catch{return false;}
 }
 private crypt<T>(scope:string,salt:Buffer,fn:(key:Buffer,aad:Buffer)=>T){
  privateFile(join(this.root,'aimp-network.json'));
  const device=this.network.attachmentSession(scope);
  const aad=Buffer.from(canonical([domain,scope,device.address,device.device,device.fingerprint,device.relay]));
  const pk=createPrivateKey(device.key);
  if(pk.asymmetricKeyType!=='ed25519')throw blocked();
  const raw=pk.export({format:'der',type:'pkcs8'});
  let key:Buffer|undefined;
  try{
   key=Buffer.from(hkdfSync('sha256',raw,salt,domain,32));
   return fn(key,aad);
  }finally{raw.fill(0);key?.fill(0);}
 }
 read(scope:string):Config{
  try{
   const file=this.path(scope);
   privateFile(file);
   const fd=openSync(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0));
   let bytes:Buffer;
   try{
    const stat=fstatSync(fd);
    if(!stat.isFile()||stat.size<100||stat.size>8192)throw blocked();
    const value=readFileSync(fd,'utf8');
    if(!value.startsWith('AIMP-R2-1\n'))throw blocked();
    bytes=Buffer.from(value.slice(10),'base64');
    if('AIMP-R2-1\n'+bytes.toString('base64')!==value)throw blocked();
   }finally{closeSync(fd);}
   return this.crypt(scope,bytes.subarray(0,32),(key,aad)=>{
    const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(32,44),{authTagLength:16});
    decipher.setAAD(aad);
    decipher.setAuthTag(bytes.subarray(44,60));
    const data=Buffer.concat([decipher.update(bytes.subarray(60)),decipher.final()]);
    try{return decodeConfig(data.toString('utf8'));}finally{data.fill(0);}
   });
  }catch{throw blocked();}
 }
 async import(scope:string,path:string,current:()=>boolean){
  if(!isAbsolute(path)||!path.toLowerCase().endsWith('.json')||!current())throw blocked();
  try{
   const config=storage(path);
   await this.verify(config);
   if(!current())throw blocked();
   const file=this.path(scope),value=canonical(config);
   if(existsSync(file)&&canonical(this.read(scope))!==value)throw new KTeamError('aimp_storage_exists',409);
   if(!existsSync(file)){
    const salt=randomBytes(32),iv=randomBytes(12);
    const sealed=this.crypt(scope,salt,(key,aad)=>{
     const cipher=createCipheriv('aes-256-gcm',key,iv,{authTagLength:16});
     cipher.setAAD(aad);
     const data=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);
     return Buffer.concat([salt,iv,cipher.getAuthTag(),data]).toString('base64');
    });
    writeFileAtomicallySync(file,'AIMP-R2-1\n'+sealed);
   }
   if(canonical(this.read(scope))!==value)throw blocked();
   return {configured:true};
  }catch(e){
   if(e instanceof KTeamError)throw e;
   throw blocked();
  }
 }
}
