// 只核对同仓库、同一份 mobile 源码的失败发布。原始日志和签名信息不进入摘要。
import {execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';

const knownErrors=[
  ['agreement', /agreement|contract.*(?:missing|expired|pending|invalid|in effect)|license.*(?:accept|updated)/i],
  ['developer_portal', /developer portal|developer services|communication with apple failed/i],
  ['account_required', /apple id|app store connect access|account.*required|log in to|add a new account/i],
  ['developer_membership', /membership.*(?:renew|expire)|not enrolled/i],
  ['authentication', /unable to authenticate|authentication failed|no accounts|session.*expired|failed to log in|account.*locked/i],
  ['cloud_signing', /cloud[- ](?:managed|signing)|cloud certificate/i],
  ['access_denied', /not (?:permitted|authorized)|permission|access denied|forbidden|insufficient privileges/i],
  ['access_role', /account holder|admin role|app manager|user role|unavailable for this team/i],
  ['account_inactive', /account.*(?:inactive|expired|disabled)|cannot be used for development/i],
  ['certificate_limit', /maximum number.*certificates|certificate limit|already has.*certificate/i],
  ['device_registration', /no devices|device.*not registered|register.*device/i],
  ['cloud_signing_disabled', /cloud signing.*not enabled|cloud-managed.*disabled/i],
  ['provisioning_update', /provisioning updates|automatic signing is disabled|requires automatic signing/i],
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
  ['api_auth', /authentication key|authentication token|issuer id|invalid token|api key/i],
  ['framework', /framework.*(?:missing|invalid|not found)|embedded binary/i],
  ['export_compliance', /export compliance|encryption documentation/i],
  ['minimum_version', /minimum deployment|deployment target|minimumosversion/i],
  ['developer_support', /contact.*(?:apple|developer).*support/i],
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
  const lines=log.split(/\r?\n/);
  const errors=lines.filter(line=>/\berror[: ]|^error\b|failed:|ITMS-\d{5}|Error Domain=/i.test(line)).slice(-20).join('\n');
  for(const [kind,pattern]of knownErrors)if(pattern.test(errors))marks.push(kind);
  for(const id of new Set(errors.match(/\bITMS-\d{5}\b/g)))marks.push(id);
  for(const id of new Set(errors.match(/\b(?:IDEDistributionErrorDomain|DVTPortalServiceErrorDomain|NSURLErrorDomain|DVTDeveloperAccountErrorDomain|IDEProvisioningErrorDomain) Code=-?\d{1,6}\b/g))){
    marks.push(id.replace(' Code=','_'));
  }
  return marks.length?marks.slice(0,20):['unclassified'];
}

export function failedJob(id,repo,read,sameSource,requireMainRevision=false){
  if(!/^[1-9][0-9]{0,15}$/.test(id)||!/^[-\w.]+\/[-\w.]+$/.test(repo))throw Error('invalid_request');
  const run=read('runs/'+id);
  const sha=run.head_sha;
  if(String(run.id)!==id||run.repository?.full_name!==repo||run.event!=='workflow_dispatch'||
     run.path!=='.github/workflows/mobile.yml'||run.head_branch!=='main'||run.conclusion!=='failure'||
     !/^[a-f0-9]{40}$/.test(sha)||!sameSource(sha))throw Error('unexpected_release');
  const {jobs:latest,total_count}=read('runs/'+id+'/jobs?filter=latest');
  if(!Array.isArray(latest)||latest.length!==total_count||!Number.isSafeInteger(run.run_attempt)||run.run_attempt<1)
    throw Error('incomplete_run');
  const step=(job,name,conclusion)=>{
    const matches=job.steps?.filter(s=>s.name===name);
    return matches?.length===1&&matches[0].conclusion===conclusion;
  };
  const jobs=latest.filter(j=>j.name==='testflight');
  const [job]=jobs;
  if(jobs.length!==1||String(job.run_id)!==id||!Number.isSafeInteger(job.id)||job.id<=0||
     job.run_attempt!==run.run_attempt||job.head_sha!==sha||
     job.conclusion!=='failure'||!step(job,'Archive and upload to TestFlight','failure')){
    throw Error('unexpected_job');
  }
  if(requireMainRevision){
    // A tag-only build also has a main head_sha, but skips the selected-revision guard.
    const verified=latest.filter(j=>j.name==='verify');
    if(verified.length!==1||String(verified[0].run_id)!==id||verified[0].conclusion!=='success'||
       verified[0].head_sha!==sha||verified[0].run_attempt!==run.run_attempt||
       !step(verified[0],'Require the selected main revision for mobile-only builds','success')||
       !step(job,'Verify release source and version','success'))throw Error('unverified_main_revision');
  }
  return job.id;
}

// Keep only the tail, including the final Xcode errors. Do not echo command errors or signed URLs.
async function tail(stream){
  let text='';
  stream.setEncoding('utf8');
  for await(const chunk of stream)text=(text+chunk).slice(-1024*1024);
  return text;
}

async function logSummary(args){
  const child=spawn('gh',args,{stdio:['ignore','pipe','pipe'],timeout:90000});
  const [[code],log,stderr]=await Promise.all([once(child,'close'),tail(child.stdout),tail(child.stderr)]);
  if(code===0&&log.trim())return classify(log);
  const status=stderr.match(/\bHTTP (401|403|404|410|429|5\d\d)\b/);
  return [status?'http_'+status[1]:code===0?'empty_log':'log_unavailable'];
}

async function inspect(sourceOnly){
  const repo=process.env.GITHUB_REPOSITORY;
  const options={encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:60000,maxBuffer:32*1024*1024};
  const git=(...args)=>execFileSync('git',args,options).trim();
  const get=path=>execFileSync('gh',['api','repos/'+repo+'/actions/'+path],options);
  let revision;
  const job=failedJob(process.env.FAILED_RUN,repo,path=>JSON.parse(get(path)),sha=>{
    git('merge-base','--is-ancestor',sha,'HEAD');
    revision=sha;
    const expectedTree=sourceOnly?process.env.RECOVERY_TREE:git('rev-parse','HEAD:mobile');
    return /^[a-f0-9]{40}$/.test(expectedTree)&&git('rev-parse',sha+':mobile')===expectedTree;
  },sourceOnly);
  if(sourceOnly){
    // Only the full commit from a verified failed main run may select source.
    process.stdout.write(revision);
    return;
  }
  let result=await logSummary(['api','repos/'+repo+'/actions/jobs/'+job+'/logs']);
  if(/^(http_|empty_log|log_unavailable|unclassified)/.test(result[0])){
    const fallback=await logSummary(['run','view','-R',repo,'--job',String(job),'--log-failed']);
    result=[...result,'failed_step',...fallback];
  }
  console.log('::notice title=TestFlight::Previous attempt: '+result.join(', '));
}

if(import.meta.main){
  try{
    if(process.argv[2]==='--xcode-summary'){
      console.log('::notice title=TestFlight::Xcode diagnostics: '+classify(await tail(process.stdin)).join(', '));
    }else await inspect(process.argv[2]==='--recovery-source');
  }
  catch{
    console.log('::error title=TestFlight::Cannot verify this failed release against the selected build.');
    process.exitCode=1;
  }
}
