// An upload can fail validation before the corresponding TestFlight build exists.
// This read-only query is limited to the app, iOS version and build number in the verified checkout.
import {createPrivateKey,sign} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {classify} from './inspect-testflight.mjs';

const states=new Set(['AWAITING_UPLOAD','PROCESSING','FAILED','COMPLETE']);

export async function uploadHistory(app,get){
  const identity=app.ios.bundleIdentifier;
  const apps=await get('apps',{'filter[bundleId]':identity,'fields[apps]':'bundleId',limit:'2'});
  if(apps.length!==1||apps[0].attributes?.bundleId!==identity||!/^\d+$/.test(apps[0].id))throw Error('app_mismatch');
  const rows=await get('apps/'+apps[0].id+'/buildUploads',{
    'filter[platform]':'IOS','filter[cfBundleVersion]':app.ios.buildNumber,'filter[cfBundleShortVersionString]':app.version,
    'fields[buildUploads]':'cfBundleShortVersionString,cfBundleVersion,platform,state,uploadedDate',limit:'20',
  });
  return rows.map(row=>{
    const a=row.attributes;
    if(row.type!=='buildUploads'||a?.cfBundleShortVersionString!==app.version||a.cfBundleVersion!==app.ios.buildNumber||
       a.platform!=='IOS'||!states.has(a.state?.state)||
       (a.uploadedDate!=null&&(typeof a.uploadedDate!=='string'||!a.uploadedDate.trim())))throw Error('unexpected_upload');
    const errors=a.state.errors??[];
    if(!Array.isArray(errors))throw Error('unexpected_upload');
    const categories=errors.length?classify(errors.slice(0,20).map(item=>'error: '+item.code+' '+item.description).join('\n')):[];
    return [a.state.state,a.uploadedDate?'uploaded':'no_upload_date',...categories].join(', ');
  });
}

export function requireAvailable(rows,recovery=false){
  // Only an approved recovery may reuse the original, still empty upload slot.
  if(!Array.isArray(rows)||rows.length>1||(rows.length===1&&(!recovery||rows[0]!=='AWAITING_UPLOAD, no_upload_date'))){
    throw Error('upload_not_available');
  }
}

export function completePage({data,links,meta}){
  if(!Array.isArray(data)||links?.next||meta?.paging?.total!=null&&meta.paging.total!==data.length)
    throw Error('incomplete_response');
  return data;
}

async function check(){
  const {expo}=JSON.parse(readFileSync(new URL('../mobile/app.json',import.meta.url),'utf8'));
  const key=createPrivateKey(readFileSync(process.env.APPLE_AUTH_KEY_PATH));
  const encode=v=>Buffer.from(JSON.stringify(v)).toString('base64url');
  const iat=Math.floor(Date.now()/1000);
  const unsigned=encode({alg:'ES256',kid:process.env.APPLE_API_KEY_ID,typ:'JWT'})+'.'+
    encode({iss:process.env.APPLE_API_ISSUER,iat,exp:iat+120,aud:'appstoreconnect-v1'});
  const token=unsigned+'.'+sign('sha256',Buffer.from(unsigned),{key,dsaEncoding:'ieee-p1363'}).toString('base64url');
  const result=await uploadHistory(expo,async(path,params)=>{
    const url=new URL('/v1/'+path,'https://api.appstoreconnect.apple.com');
    url.search=new URLSearchParams(params).toString();
    const res=await fetch(url,{method:'GET',redirect:'error',headers:{authorization:'Bearer '+token},signal:AbortSignal.timeout(20000)});
    if(!res.ok)throw Error('HTTP '+res.status);
    return completePage(await res.json());
  });
  if(!result.length)console.log('::notice title=TestFlight::No matching iOS upload records at query time.');
  for(const row of result)console.log('::notice title=TestFlight::Apple upload: '+row);
  if(process.argv[2]==='--ensure-available')requireAvailable(result,!!process.env.RECOVERY_RUN);
}

if(import.meta.main){
  try{await check();}
  catch(error){
    if(error?.message==='upload_not_available'){
      console.log('::error title=TestFlight::Existing or ambiguous Apple upload. Upload stopped.');
    }else{
      const status=/^HTTP [45]\d\d$/.test(error?.message)?' ('+error.message+')':'';
      console.log('::error title=TestFlight::Apple upload history unknown'+status+'.');
    }
    process.exitCode=1;
  }
}
