export const redactionCategories=Object.freeze([
 'paymentCard','secureFieldValue','apiKey','privateKey','bearerToken',
 'basicAuth','credentialedURL','jwt','sessionCookie','otp'
] as const);
export type RedactionCategory=typeof redactionCategories[number];
export type RedactionSummary={totalCount:number;categories:Partial<Record<RedactionCategory,number>>};

const mask='[REDACTED]';
const otpContext=/(?:验证码|校验码|动态码|一次性密码|\b(?:(?:otp|2fa)(?:[ -]?(?:code|token))?|(?:verification|one[ -]?time)[ -]?(?:code|password|passcode)))/iu;
const otpCode=String.raw`(?:G-)?(?:\d{3}[ -]\d{3}|\d{4,8})`;
const otpValue=new RegExp(String.raw`^["'【「(\[]?`+otpCode+String.raw`["'】」)\]]?$`,'iu');
const otpAfter=new RegExp(otpContext.source+String.raw`["']?\s*(?:(?:is\b|为|(?:好像)?是)\s*)?(?:[:：=]\s*)?["'【「(\[]?(`+
 otpCode+String.raw`)(?!\d|[-/.:]\d|\s*[年月日元])`,'dgiu');
const otpBefore=new RegExp(String.raw`(?<![\w./:-])(?:["'【「(\[])?(`+otpCode+
 String.raw`)["'】」)\]]?\s*(?:is\s+(?:your\s+|the\s+)?|[是为](?:你的|您的)?)`+otpContext.source,'dgiu');
const secureName=/(?:password|passcode|passwd|pwd|secret(?:[_-]?access[_-]?key)?|(?:access|refresh)[_-]?token|(?<![a-z])pin|密码|口令|密钥)/iu;
const secureKey=new RegExp(secureName.source+'$','iu');
const assignedValue=String.raw`("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;，。]+)`;
const assignedSecret=new RegExp(secureName.source+String.raw`["']?\s*(?:[:=：]|is\b|是|为)\s*`+assignedValue,'dgiu');
const spokenSecret=new RegExp(secureName.source+String.raw`\s+(?!is\b|[:=]|\[REDACTED\])("[^"\r\n]+"|'[^'\r\n]+'|[!-~]+)`,'dgiu');
// Capture just the credential when the surrounding label is safe to retain.
const rules:[RedactionCategory,RegExp][]=[
 ['privateKey',/-----BEGIN (?:[A-Z0-9 -]+ )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END (?:[A-Z0-9 -]+ )?PRIVATE KEY(?: BLOCK)?-----|$)/dgu],
 ['sessionCookie',/\b(?:set-)?cookie"\s*:\s*"((?:\\.|[^"\\])*)"/dgiu],
 ['sessionCookie',/\b(?:set-)?cookie\s*:\s*([^\r\n]+)/dgiu],
 ['sessionCookie',/\b(?:__Host-|__Secure-)?(?:session(?:[_-]?(?:id|key|token|cookie))?|sid|jsessionid|phpsessid|connect\.sid|asp\.net_sessionid|auth_token|csrf_token)\s*=\s*("[^"]*"|[^\s;,&]+)/dgiu],
 ['credentialedURL',/\b[a-z][\w+.-]*:\/\/([^\s/?#@:]+|[^\s/?#@:]*:[^\s"'<>]*)(?=@[^\s/?#])/dgiu],
 ['bearerToken',/\b(?:bearer|authorization["']?\s*:\s*["']?token)\s+["']?([\w.~+/-]+=*)/dgiu],
 ['basicAuth',/\b(?:authorization["']?\s*:\s*["']?)?basic\s+["']?([a-z0-9+/_-]+={0,2})/dgiu],
 ['jwt',/eyJ[\w-]+={0,2}\.(?:[\w-]*={0,2}\.[\w-]+={0,2}\.[\w-]+={0,2}\.[\w-]+={0,2}|[\w-]+={0,2}\.[\w-]*={0,2})/dgu],
 ['apiKey',/(?<![a-zA-Z0-9])(?:sk-(?:proj-|ant-)?|AIza|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|ASIA|[sr]k_(?:live|test)_|glpat-|hf_|LTAI|AKID|npm_|gsk_)[\w-]+/dgu],
 ['apiKey',/(?<![a-zA-Z0-9])ya29\.[\w.-]+/dgu],
 ['apiKey',/\bapi[_ -]?key["']?\s*[:=：]\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;，。&]+)/dgiu],
 ['otp',otpAfter],['otp',otpBefore],
 ['secureFieldValue',assignedSecret],['secureFieldValue',spokenSecret],
 // Check every length independently. A neighbouring count separated by
 // a space must not absorb a valid card into a longer invalid candidate.
 ...Array.from({length:7},(_,i):[RedactionCategory,RegExp]=>[
  'paymentCard',new RegExp(String.raw`(?<!\d)(?=(\d(?:[ .\u00a0\u3000-]?\d){${12+i}})(?!\d))`,'dgu')
 ])
];

function luhn(candidate:string){
 const digits=candidate.replace(/\D/gu,'');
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
    // Outside headers, require decoded user:password regardless of label casing.
    if(category==='basicAuth'&&!/^authorization/iu.test(match[0])&&!hasBasicSeparator(value))continue;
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

const password=/(?:secure[ _-]?(?:text|field)|password|passcode|passwd|密码|口令|密钥)/iu;
const descriptor=/^(?:ax)?(?:role|subrole|type|inputtype|name|label|identifier|id|title|placeholder|autocomplete|description|help)$/iu;
const content=/^(?:ax)?(?:value|text|content|selectedtext|stringvalue|attributedstringvalue|rawvalue|displayvalue|valuedescription|innertext|textcontent)$/iu;

export function redactControlSnapshot<T>(snapshot:T){
 const {summary,count,clean}=counter();
 const active=new WeakSet<object>();
 function visit(value:unknown,inSecureField=false):unknown{
  if(typeof value==='string')return clean(value);
  if(value===null||typeof value==='number'||typeof value==='boolean'||value===undefined)return value;
  if(typeof value!=='object')throw Error('voice_snapshot_invalid');
  if(active.has(value))return mask;
  active.add(value);
  const result=Array.isArray(value)?value.map(item=>visit(item,inSecureField)):visitObject(value,inSecureField);
  active.delete(value);
  return result;
 }
 function visitObject(value:object,inSecureField:boolean){
  if(![Object.prototype,null].includes(Object.getPrototypeOf(value)))
   throw Error('voice_snapshot_invalid');
  const entries=Object.entries(value);
  let secure=inSecureField,otp=false;
  for(const [name,field] of entries){
   const key=name.replace(/[_-]/gu,'');
   if(/^(?:is)?(?:secure|password|secureTextEntry|protected|passwordfield)$/iu.test(key)&&field===true)secure=true;
   if(descriptor.test(key)&&typeof field==='string'){
    secure ||= password.test(field)||secureKey.test(field);
    otp ||= otpContext.test(field);
   }
  }
  return Object.fromEntries(entries.map(([key,field])=>{
   const normalized=key.replace(/[_-]/gu,'');
   const cleanedKey=clean(key);
   const direct=secureKey.test(key)&&typeof field!=='boolean';
   const payload=content.test(normalized);
   let category:RedactionCategory|undefined;
   if(direct||secure&&payload)category='secureFieldValue';
   else if((otp&&payload||otpContext.test(normalized))&&(typeof field==='string'||typeof field==='number')&&otpValue.test(String(field)))category='otp';
   else if(typeof field==='string'&&/^(?:apikey|xapikey)$/iu.test(normalized))category='apiKey';
   else if(typeof field==='string'&&/^(?:cookie|setcookie|sessionid|sessiontoken|csrftoken)$/iu.test(normalized))category='sessionCookie';
   if(category&&field!=null&&field!==''&&field!==mask){
    count(category);
    return [cleanedKey,mask];
   }
   if(payload&&typeof field==='number'&&Number.isInteger(field)){
    const text=String(field);
    if(clean(text)!==text)return [cleanedKey,mask];
   }
   return [cleanedKey,visit(field,secure)];
  }));
 }
 return {snapshot:visit(snapshot) as T,summary};
}
