import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {release,tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {VoiceTiles,type VoiceChange,type TileKernel} from '../desktop/voice-tiles.js';
import {privateTempDir} from './helpers/private-temp.js';

type Upload=Parameters<VoiceTiles['offer']>[1];
const width=385,height=319;
async function replay(kernel?:TileKernel,unavailable=false){
 let loads=0;
 const tiles=new VoiceTiles(()=>{
  loads++;
  if(unavailable)throw Error('missing_addon');
  return kernel;
 });
 const uploads:{bytes:Buffer;area:Parameters<Upload>[1]}[]=[],changes:VoiceChange[]=[];
 const send:Upload=async(bytes,area)=>{
  uploads.push({bytes:Buffer.from(bytes),area});
  return 'frame-'+uploads.length;
 };
 async function frame(stableHash:string,edit?:(rgb:Buffer)=>void,axRevision='initial'){
  const rgb=Buffer.alloc(width*height*3,96);
  edit?.(rgb);
  const before=Buffer.from(rgb);
  const result=await tiles.offer({codec:'h264',format:'annexb',hardware:true,keyFrame:true,
   width:width+1,height:height+1,data:Buffer.from(stableHash),rgb,stableHash,
   identity:'window',axRevision,source:{png:Buffer.of(1),width,height}},
   send,change=>{changes.push(change);return true;});
  assert.deepEqual(rgb,before);
  return result;
 }
 const edit=(b:Buffer)=>{for(let y=2;y<18;y++)b.fill(234,y*width*3,(y*width+22)*3);};
 try{
  const first=await frame('initial'),same=await frame('initial');
  assert.equal(loads,0);
  const results=[first,same,await frame('near',b=>b.fill(97)),
   await frame('local',edit),await frame('edge',b=>{edit(b);b[b.length-1]=0;}),
   await frame('large',b=>b.fill(220,0,Math.floor(b.length/2))),
   await frame('accessibility',b=>b.fill(220,0,Math.floor(b.length/2)),'new'),
  ];
  assert.equal(loads,1);
  assert.deepEqual(results.map(x=>x?.event),['key','same','near','tile','tile','key','key']);
  return {results,uploads,changes};
 }finally{tiles.close();}
}

test('画面计算异常时用原帧恢复，只进行一次准入与上传，并停用本段的异常模块',async()=>{
 const expected=await replay();
 assert.deepEqual(await replay(undefined,true),expected);
 for(const invalid of [NaN,width*height+1,undefined]){
  let calls=0;
  const actual=await replay(()=>{
   calls++;
   if(invalid===undefined)throw Error('unavailable');
   return invalid;
  });
  assert.deepEqual(actual,expected);
  assert.equal(calls,1);
 }
});

test('原生分块与既有路径的准入、区域和上传字节一致，拒绝越界与重叠输出',
 {skip:process.platform!=='darwin'||process.arch!=='arm64'||parseInt(release(),10)<24},async t=>{
 const {buildVoiceTiles}=await import(new URL('../../scripts/build-voice-tiles.mjs',import.meta.url).href);
 const root=fileURLToPath(new URL('../../blood/tiles',import.meta.url));
 const dir=privateTempDir(join(tmpdir(),'kteam-voice-tiles-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const addon=join(dir,'voice-tiles.node');
 if(!buildVoiceTiles(root,addon))return t.skip('未启用 Blood 0.0.30');
 assert.deepEqual(execFileSync('xcrun',['nm','-gUj',addon],{encoding:'utf8'}).trim().split('\n').sort(),
  ['_napi_register_module_v1','_node_api_module_get_api_version_v1']);
 const native:TileKernel=createRequire(import.meta.url)(addon);
 const a=Buffer.alloc(3*33*2),b=Buffer.from(a),mask=Uint8Array.of(1,1),counts=new Uint16Array(2);
 b[0]=45;b[b.length-1]=2;
 assert.equal(native(a,b,33,2,mask,counts),-2);
 assert.deepEqual([...counts],[1,1]);
 assert.equal(native(a,b,33,2,Uint8Array.of(1,0),counts),-1);
 assert.deepEqual([...counts],[1,0]);
 assert.equal(native(a,a,33,0,0,32,2),1);
 assert.throws(()=>native(a,b,33,2,mask,new Uint16Array(a.buffer,a.byteOffset,2)),/voice_tiles_invalid/);
 assert.throws(()=>native(a,b,33,2,mask,new Uint16Array(1)),/voice_tiles_invalid/);
 assert.throws(()=>native(a,b,33,32,0,2,1),/voice_tiles_invalid/);
 assert.throws(()=>native(a,b,33,-1,0,2,1),/voice_tiles_invalid/);
 assert.throws(()=>native(a,b,33,0.5,0,2,1),/voice_tiles_invalid/);
 let scans=0,scores=0;
 const current=await replay((...args:unknown[])=>{
  if(args.length===6)scans++;else scores++;
  return Reflect.apply(native,undefined,args);
 });
 assert.deepEqual(current,await replay());
 assert.equal(scans,5);
 assert.ok(scores>0);
});
