import {createHash,verify,type KeyObject} from 'node:crypto';
import {z} from 'zod';
import {KTeamError} from '../../errors.js';
import {canonical,parseJson} from '../../protocol/json.js';
import {comparePluginVersions,officialIds,type OfficialId,type OfficialRelease} from '../../protocol/official-plugins.js';
import {packageBytes} from '../team/manifest.js';
import {downloadOfficial,maxCatalogBytes} from './download.js';
import {officialVersion} from './workspace.js';

const publicKey='-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAaIQ4yhmwRRAHhpZnH0m3poi4NgJjop4Qn5kWLDcNzXQ=\n-----END PUBLIC KEY-----\n';
const plain=z.string().min(1).max(200).refine(s=>s===s.trim()&&!/[\p{Cc}\p{Default_Ignorable_Code_Point}]/u.test(s));
const release=z.strictObject({
 id:z.enum(officialIds),version:officialVersion,api:z.number().int().min(1).max(1000),
 summary:plain,changes:plain,sha256:z.string().regex(/^[a-f0-9]{64}$/),bytes:z.number().int().positive().max(packageBytes)
});
const envelope=z.strictObject({
 registry:z.strictObject({format:z.literal(1),revision:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  plugins:z.array(release).min(1).max(officialIds.length).refine(items=>new Set(items.map(item=>item.id)).size===items.length)}),
 signature:z.string().regex(/^[A-Za-z0-9+/]{86}==$/)
});
function badSignature():never{throw new KTeamError('official_catalog_invalid',409);}
function badPackage():never{throw new KTeamError('official_package_invalid',409);}
function incompatible():never{throw new KTeamError('client_upgrade_required',409);}
const decode=(bytes:Buffer)=>new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');

// Only the owner constructs a feed. Neither settings nor incoming RPCs can choose a URL or key.
export class OfficialFeed{
 constructor(private readonly key:string|KeyObject=publicKey,private readonly fetchAsset=downloadOfficial){}
 read(signed:string){
  try{
   const {registry,signature}=envelope.parse(parseJson(signed,maxCatalogBytes));
   const bytes=Buffer.from(signature,'base64');
   if(bytes.toString('base64')===signature&&verify(null,Buffer.from(canonical(registry)),this.key,bytes))return registry;
  }catch{return badSignature();}
  return badSignature();
 }
 async fetch(signal?:AbortSignal){
  const bytes=await this.fetchAsset(undefined,signal);
  try{return decode(bytes);}catch{return badSignature();}
 }
 checkUpdate(previous:string|undefined,incoming:string){
  const next=this.read(incoming);
  if(!previous)return;
  const current=this.read(previous);
  if(next.revision<current.revision||next.revision===current.revision&&canonical(current)!==canonical(next))badSignature();
  for(const old of current.plugins){
   const item=next.plugins.find(p=>p.id===old.id);
   if(!item||comparePluginVersions(item.version,old.version)<0||
      item.version===old.version&&canonical(item)!==canonical(old))badSignature();
  }
 }
 private release(signed:string,id:OfficialId):OfficialRelease{
  const entry=this.read(signed).plugins.find(row=>row.id===id);
  if(!entry)badPackage();
  if(entry.api!==1)incompatible();
  return entry;
 }
 // Check installed editions and rollback copies again using the original, signed release receipt.
 verify(signed:string,id:OfficialId,manifest:unknown){
  const entry=this.release(signed,id);
  try{
   const m=manifest as {id?:unknown;version?:unknown;hostApi?:unknown};
   const bytes=Buffer.from(canonical(m));
   if(m.id===id&&m.version===entry.version&&m.hostApi===entry.api&&bytes.length===entry.bytes&&hash(bytes)===entry.sha256)return entry;
  }catch{return badPackage();}
  return badPackage();
 }
 async download(signed:string,id:OfficialId,signal?:AbortSignal){
  const entry=this.release(signed,id);
  const bytes=await this.fetchAsset(entry,signal);
  if(bytes.length!==entry.bytes||hash(bytes)!==entry.sha256)badPackage();
  try{
   const value=parseJson(decode(bytes),packageBytes);
   this.verify(signed,id,value);
   return value;
  }catch{return badPackage();}
 }
}
