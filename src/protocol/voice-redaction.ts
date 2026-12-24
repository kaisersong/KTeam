export const redactionCategories=Object.freeze([
 'paymentCard','secureFieldValue','apiKey','privateKey','bearerToken',
 'basicAuth','credentialedURL','jwt','sessionCookie','otp'
] as const);
export type RedactionCategory=typeof redactionCategories[number];
export type RedactionSummary={totalCount:number;categories:Partial<Record<RedactionCategory,number>>};

const mask='[REDACTED]';
const otpContext=/(?:验证码|校验码|动态码|一次性密码|\b(?:(?:otp|2fa)(?:[ -]?(?:code|token))?|(?:verification|one[ -]?time)[ -]?(?:code|password|passcode)))/iu;
const otpAfter=new RegExp(otpContext.source+String.raw`["']?\s*(?:(?:is\b|为|是)\s*)?(?:[:：=]\s*)?["']?(\d{4,8})(?!\d|[-/.]\d|\s*[年月日元])`,'dgiu');
const otpBefore=new RegExp(String.raw`(?<![\d./:-])(\d{4,8})\s*(?:is\s+(?:your\s+|the\s+)?|是(?:你的|您的)?|为(?:你的|您的)?)`+otpContext.source,'dgiu');
// Capture just the credential when the surrounding label is safe to retain.
const rules:[RedactionCategory,RegExp][]=[
 ['privateKey',/-----BEGIN (?:[A-Z0-9 -]+ )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9 -]+ )?PRIVATE KEY-----|$)/dgu],
 ['sessionCookie',/\b(?:set-)?cookie\s*:\s*([^\r\n]+)/dgiu],
 ['sessionCookie',/\b(?:__Host-|__Secure-)?(?:session(?:[_-]?(?:id|key|token|cookie))?|sid|jsessionid|phpsessid|connect\.sid|asp\.net_sessionid|auth_token)\s*=\s*("[^"]*"|[^\s;,]+)/dgiu],
 ['credentialedURL',/\b[a-z][\w+.-]*:\/\/([^\s/?#@:]*:[^\s/?#]*)(?=@[^\s/?#])/dgiu],
 ['bearerToken',/\bbearer\s+([\w.~+/-]+=*)/dgiu],
 ['basicAuth',/\bbasic\s+([a-z0-9+/_-]{4,}={0,2})/dgiu],
 ['jwt',/eyJ[\w-]+\.[\w-]+\.[\w-]+/dgu],
 ['apiKey',/(?<![a-zA-Z0-9])(?:sk-(?:proj-|ant-)?|AIza|gh[po]_|github_pat_|xox[baprs]-|AKIA|npm_|gsk_)[\w-]+/dgu],
 ['apiKey',/\bapi[_ -]?key["']?\s*[:=：]\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;，。&]+)/dgiu],
 ['otp',otpAfter],['otp',otpBefore],
 ['secureFieldValue',/(?:\b(?:password|passcode)\b|密码)["']?\s*(?:[:=：]|is\b|是|为)\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;，。]+)/dgiu],
 // Check every length independently. A neighbouring count separated by
 // a space must not absorb a valid card into a longer invalid candidate.
 ...Array.from({length:7},(_,i):[RedactionCategory,RegExp]=>[
  'paymentCard',new RegExp(String.raw`(?<!\d)(?=(\d(?:[ -]?\d){${12+i}})(?!\d))`,'dgu')
 ])
];

function luhn(candidate:string){
 const digits=candidate.replace(/[ -]/gu,'');
 let sum=0,double=false;
 for(let i=digits.length-1;i>=0;i--){
  const n=Number(digits[i])*(double?2:1);
  sum+=n>9?n-9:n;
  double=!double;
 }
 return sum%10===0;
}

function hasBasicSeparator(value:string){
 try{return atob(value).includes(':');}
 catch{return false;}
}

function counter(){
 const summary:RedactionSummary={totalCount:0,categories:{}};
 const count=(category:RedactionCategory)=>{
  summary.totalCount++;
  summary.categories[category]=(summary.categories[category]??0)+1;
 };
 // Match the original input so a shorter nested token cannot hide the
 // surrounding credential. Count each merged span once.
 function clean(text:string){
  const spans:{start:number;end:number;category:RedactionCategory}[]=[];
  for(const [category,pattern] of rules){
   for(const match of text.matchAll(pattern)){
    const value=match[1]??match[0];
    if(value===mask||category==='paymentCard'&&!luhn(value))continue;
    // Ordinary phrases such as “basic settings” have no credential separator.
    if(category==='basicAuth'&&/^[a-z]+$/u.test(value)&&!hasBasicSeparator(value))continue;
    const [start,end]=match.indices![1]??match.indices![0]!;
    spans.push({start,end,category});
   }
  }
  if(!spans.length)return text;
  spans.sort((a,b)=>a.start-b.start||b.end-a.end);
  let output='',offset=0;
  for(const {start,end,category} of spans){
   if(start>=offset){
    output+=text.slice(offset,start)+mask;
    count(category);
   }
   offset=Math.max(offset,end);
  }
  return output+text.slice(offset);
 }
 return {summary,count,clean};
}

export function redactVoiceTranscript(text:string){
 const {clean,summary}=counter();
 return {text:clean(text),summary};
}

const password=/(?:secure[ _-]?(?:text|field)|password|passcode|密码)/iu;
const descriptor=/^(?:ax)?(?:role|subrole|type|inputtype|name|label|identifier|id|title|placeholder|autocomplete|description|help)$/iu;
const content=/^(?:ax)?(?:value|text|content|selectedtext|stringvalue|attributedstringvalue|rawvalue|displayvalue|valuedescription|innertext|textcontent)$/iu;

export function redactControlSnapshot<T>(snapshot:T){
 const {summary,count,clean}=counter();
 function visit(value:unknown,inSecureField=false):unknown{
  if(typeof value==='string')return clean(value);
  if(Array.isArray(value))return value.map(item=>visit(item,inSecureField));
  if(value===null||typeof value==='number'||typeof value==='boolean'||value===undefined)return value;
  if(typeof value!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(value)))
   throw Error('voice_snapshot_invalid');
  const entries=Object.entries(value);
  let secure=inSecureField,otp=false;
  for(const [name,field] of entries){
   const key=name.replace(/[_-]/gu,'');
   if(/^(?:is)?(?:secure|password|secureTextEntry|protected|passwordfield)$/iu.test(key)&&field===true)secure=true;
   if(descriptor.test(key)&&typeof field==='string'){
    secure ||= password.test(field);
    otp ||= otpContext.test(field);
   }
  }
  return Object.fromEntries(entries.map(([key,field])=>{
   const normalized=key.replace(/[_-]/gu,'');
   const direct=/^(?:password|passcode|密码)$/iu.test(normalized)&&typeof field!=='boolean';
   const payload=content.test(normalized);
   let category:RedactionCategory|undefined;
   if(direct||secure&&payload)category='secureFieldValue';
   else if((otp&&payload||otpContext.test(normalized))&&/^\d{4,8}$/u.test(String(field)))category='otp';
   else if(typeof field==='string'&&/^(?:apikey|xapikey)$/iu.test(normalized))category='apiKey';
   else if(typeof field==='string'&&/^(?:cookie|setcookie|sessionid|sessiontoken)$/iu.test(normalized))category='sessionCookie';
   if(category&&field!=null&&field!==''&&field!==mask){
    count(category);
    return [key,mask];
   }
   if(payload&&typeof field==='number'&&Number.isInteger(field)){
    const text=String(field);
    if(clean(text)!==text)return [key,mask];
   }
   return [key,visit(field,secure)];
  }));
 }
 return {snapshot:visit(snapshot) as T,summary};
}
