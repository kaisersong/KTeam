// Executed in a fresh process. The outer event loop stays available to enforce a deadline
// even when the owning desktop exits during a computation.
import {Worker,isMainThread,parentPort,workerData} from 'node:worker_threads';
import {boundedModule,inputLimit,moduleBytes,resultLimit} from './wasm-format.js';

type Job={module:string;sha256:string;input?:string};
type Runtime={
 memory:WebAssembly.Memory;
 __wasm_call_ctors?:()=>void;
 blood_alloc:(size:number,alignment:number)=>number;
 kteam_run_v1:(input:number,size:number,output:number,capacity:number)=>number;
};

function execute(job:Job):Uint8Array{
 const module=boundedModule(moduleBytes(job));
 if(job.input===undefined)return Buffer.from('checked');
 const bytes=Buffer.from(job.input);
 if(!bytes.length||bytes.length>inputLimit)throw Error();
 const vm=new WebAssembly.Instance(module,{}).exports as unknown as Runtime;
 vm.__wasm_call_ctors?.();
 const src=vm.blood_alloc(bytes.length,8)>>>0,dst=vm.blood_alloc(resultLimit,8)>>>0;
 const end=vm.memory.buffer.byteLength;
 if(!src||!dst||src+bytes.length>end||dst+resultLimit>end||
    (dst<src+bytes.length&&src<dst+resultLimit))throw Error();
 new Uint8Array(vm.memory.buffer,src,bytes.length).set(bytes);
 const length=vm.kteam_run_v1(src,bytes.length,dst,resultLimit)>>>0;
 if(!length||length>resultLimit)throw Error();
 return new Uint8Array(vm.memory.buffer,dst,length).slice();
}

async function supervise(){
 const timeout=setTimeout(()=>process.exit(124),4000);
 const chunks:Buffer[]=[];
 let size=0;
 for await(const chunk of process.stdin){
  size+=chunk.length;
  if(size>2*1024*1024)throw Error();
  chunks.push(chunk);
 }
 const job:Job=JSON.parse(Buffer.concat(chunks).toString('utf8'));
 const worker=new Worker(process.argv[1]!,{workerData:job,env:{},execArgv:[],
  resourceLimits:{maxOldGenerationSizeMb:48,maxYoungGenerationSizeMb:8,stackSizeMb:4}});
 let received=false;
 worker.once('message',(value:Uint8Array)=>{
  if(!value.byteLength||value.byteLength>resultLimit)process.exit(1);
  received=true;
  process.stdout.write(value);
 });
 worker.once('error',()=>process.exit(1));
 worker.once('exit',code=>{
  if(code||!received)process.exit(1);
  clearTimeout(timeout);
 });
}

if(isMainThread)void supervise().catch(()=>process.exit(1));
else parentPort!.postMessage(execute(workerData));
