import {clientToken} from '../../dist/src/service/config.js';
import {localRequest} from '../../dist/src/service/windows-transport.js';
import {versionHeaders} from '../../dist/src/service/api-version.js';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';

// Probe the actual socket, including calls rejected before entering the room service.
export async function probeProtocol(root,roomId,request){
 const token=clientToken(root,'kteam-main');
 const probe=(method,path,authorization,headers)=>new Promise((resolve,reject)=>{
  const r=localRequest(root,{method,path,headers:{...headers,authorization}},res=>{
   const chunks=[];res.on('data',b=>chunks.push(b));res.on('error',reject);
   res.on('end',()=>resolve({status:res.statusCode,body:JSON.parse(Buffer.concat(chunks).toString())}));
  });
  r.on('error',reject);r.setTimeout(5000,()=>r.destroy(Error('timeout')));
  r.end(method==='POST'?'{}':undefined);
 });
 assert.equal((await probe('GET','/v1/handshake','Bearer invalid',versionHeaders())).status,401);
 const auth='Bearer '+token;
 for(const header of Object.keys(versionHeaders())){
  const mismatch={...versionHeaders(),[header]:'0'};
  assert.equal((await probe('GET','/v1/handshake',auth,mismatch)).body.access,'read_only');
  const rejected=await probe('POST','/v1/messages',auth,mismatch);
  assert.equal(rejected.status,409);
  assert.equal(rejected.body.code,'client_upgrade_required');
 }
 const msg={aimp:'1.0',id:'msg_'+randomBytes(16).toString('hex'),room_id:roomId,thread_id:'thread-'+roomId,
  from:'human://kteam.local/other',to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'invalid sender'};
 await assert.rejects(request('/v1/messages',msg),/sender_identity_mismatch/);
}
