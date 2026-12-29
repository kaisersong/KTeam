// 只核对同仓库、同一份 mobile 源码的失败发布。原始日志和签名信息不进入摘要。
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const knownErrors=[
  ['agreement', /agreement|contract.*(?:missing|expired|pending)|license.*(?:accept|updated)/i],
  ['developer_portal', /developer portal|developer services|communication with apple failed/i],
  ['account_required', /apple id|app store connect access|account.*required|log in to|add a new account/i],
  ['developer_membership', /membership.*(?:renew|expire)|not enrolled/i],
  ['authentication', /unable to authenticate|authentication failed|no accounts|session.*expired|failed to log in|account.*locked/i],
  ['cloud_signing', /cloud[- ](?:managed|signing)|cloud certificate/i],
  ['access_denied', /not (?:permitted|authorized)|permission|access denied|forbidden|insufficient privileges/i],
  ['signing_certificate', /no signing certificate|certificate.*(?:invalid|expired|revoked|not found)|private key/i],
  ['profile', /provisioning profile|no profiles for/i],
  ['team', /team (?:id|identifier)|requires a development team|no team|team.*not found/i],
  ['bundle_id', /bundle identifier|app id.*(?:match|register)/i],
  ['entitlement', /entitlement|capability/i],
  ['signature', /signature|code ?signing/i],
  ['build_number', /build number|bundle version|CFBundleVersion|redundant binary|already been uploaded/i],
  ['bundle_conflict', /duplicate bundle|already exists|bundle.*collision/i],
  ['release_train', /train.*closed|pre-release train|CFBundleShortVersionString/i],
  ['app_record', /app record|app.*not found|no suitable application/i],
  ['bundle_validation', /invalid bundle|bundle is invalid|info\.plist|invalid icon|missing.*icon|asset validation/i],
  ['privacy_manifest', /privacy manifest|privacyinfo\.xcprivacy/i],
  ['sdk', /sdk version|minimum os version|unsupported.*xcode|built with.*SDK/i],
  ['validation', /validation failed|invalid binary/i],
  ['network', /timed? out|network connection|unreachable|cannot connect|service unavailable|NSURLError/i],
  ['service_error', /server error|service error|try again later|temporarily unavailable|unexpected response/i],
  ['request_limit', /too many requests|rate limit|request limit/i],
  ['export_packaging', /ipatool|copy failed|failed to copy|\.ipa\b|package creation/i],
  ['upload', /upload failed|failed to upload|transporter|delivery failed/i],
  ['export_options', /exportOptionsPlist|export options|distribution method/i],
  ['destination', /destination matching|ineligible destinations/i],
  ['available_space', /no space left|disk.*full/i],
];

export function classify(log){
  const marks=[];
  if(/\*\* ARCHIVE SUCCEEDED \*\*/.test(log))marks.push('archive_succeeded');
  if(/\*\* ARCHIVE FAILED \*\*/.test(log))marks.push('archive_failed');
  if(/error: exportArchive|\*\* EXPORT FAILED \*\*/i.test(log))marks.push('export_failed');
  if(/\*\* EXPORT SUCCEEDED \*\*/.test(log))marks.push('export_succeeded');
  if(/uploaded package|upload succeeded|upload successful/i.test(log))marks.push('upload_reported');
  const errors=log.split(/\r?\n/).filter(line=>/\berror[: ]|^error\b|failed:|ITMS-\d{5}|Error Domain=/i.test(line)).slice(-20).join('\n');
  for(const [kind,pattern]of knownErrors)if(pattern.test(errors))marks.push(kind);
  for(const id of new Set(errors.match(/\bITMS-\d{5}\b/g)))marks.push(id);
  return marks.length?marks.slice(0,20):['unclassified'];
}

export function failedJob(id,repo,read,sameSource){
  if(!/^[1-9][0-9]{0,15}$/.test(id)||!/^[-\w.]+\/[-\w.]+$/.test(repo))throw Error('invalid_request');
  const run=read('runs/'+id);
  const sha=run.head_sha;
  if(String(run.id)!==id||run.repository?.full_name!==repo||run.event!=='workflow_dispatch'||
     run.path!=='.github/workflows/mobile.yml'||run.head_branch!=='main'||run.conclusion!=='failure'||
     !/^[a-f0-9]{40}$/.test(sha)||!sameSource(sha))throw Error('unexpected_release');
  const jobs=read('runs/'+id+'/jobs?filter=latest').jobs.filter(j=>j.name==='testflight');
  const [job]=jobs;
  if(jobs.length!==1||String(job.run_id)!==id||!Number.isSafeInteger(job.id)||job.id<=0||
     job.conclusion!=='failure'||!job.steps.some(s=>s.name==='Archive and upload to TestFlight'&&s.conclusion==='failure')){
    throw Error('unexpected_job');
  }
  return job.id;
}

function inspect(){
  const repo=process.env.GITHUB_REPOSITORY;
  const options={encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:60000,maxBuffer:32*1024*1024};
  const git=(...args)=>execFileSync('git',args,options).trim();
  const get=path=>execFileSync('gh',['api','repos/'+repo+'/actions/'+path],options);
  const job=failedJob(process.env.FAILED_RUN,repo,path=>JSON.parse(get(path)),sha=>{
    git('merge-base','--is-ancestor',sha,'HEAD');
    return git('rev-parse',sha+':mobile')===git('rev-parse','HEAD:mobile');
  });
  let result;
  try{
    result=classify(get('jobs/'+job+'/logs'));
  }catch{
    result=['log_unavailable'];
  }
  console.log('::notice title=TestFlight::Previous attempt: '+result.join(', '));
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  try{inspect();}
  catch{
    console.log('::error title=TestFlight::Cannot verify this failed release against the selected build.');
    process.exitCode=1;
  }
}
