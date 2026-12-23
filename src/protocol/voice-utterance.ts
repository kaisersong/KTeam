// Shared spoken-turn prep for the renderer dispatcher and the ASR host.
// Confirmation replies stay intact. Natural language never grants approval.

export const voiceStitchGapMs=650;

const confirm=/^(?:好的?|确认|可以|行|是的|对的?|同意|没问题|ok(?:ay)?|yes)$/iu;
const stop=/^(?:请)?(?:先)?(?:停下来|停下|停住|暂停|停止|停|取消|等一下|等等|别动|别操作)(?:一下)?$/u;
const syllable=/^[嗯唔啊呃额哦噢]+$/u;
const phrase=/^(?:那个|就是说|就是|然后呢|我想想|怎么说呢?)$/u;
const leadSyllable=/^(?:嗯+|唔+|啊+|呃+|额+|哦+|噢+)(?:[，,、。.\s]+|(?=(?:请|麻烦|劳驾|帮我|替我|给我|打开|点击|单击|点按|选择|切换|切到|展开|收起|停止|停下|暂停|确认|好的?|可以)))/u;
const leadPhrase=/^(?:那个|就是说|就是|然后呢|我想想|怎么说呢?)(?:[，,、。.\s]+|(?=(?:请|麻烦|劳驾|帮我|替我|给我|打开|点击|单击|点按|选择|切换|切到|展开|收起|停止|停下|暂停)))/u;
const verbOnly=/^(?:现在)?(?:请|麻烦|劳驾)?你?(?:帮我|替我|给我)?(?:直接)?(?:打开|启动|调出|切换到|切到|切回|点击|单击|点按|选择|展开|收起|折叠|显示|隐藏)(?:一下)?$/u;
const trailing=/^(?:请|麻烦)?(?:你)?(?:帮我|替我|给我)?$/u;
const connector=/(?:然后|接着|以及|并且|还有|先把|把)$/u;

export function spokenBody(text:string){
 return text.normalize('NFKC').trim().replace(/[。.!！?？~～]+$/u,'').trim();
}
function originalBody(text:string){
 return text.trim();
}

export function isVoiceConfirmation(text:string){
 return confirm.test(spokenBody(text).replace(/[，,、\s]/gu,''));
}

export function isVoiceStop(text:string){
 return stop.test(spokenBody(text).replace(/[，,、\s]/gu,''));
}

function fillerToken(token:string){
 return syllable.test(token)||phrase.test(token);
}

export function isPureFiller(text:string){
 const body=spokenBody(text);
 if(!body||isVoiceConfirmation(body)||isVoiceStop(body))return false;
 const parts=body.split(/[，,、。.\s]+/u).filter(Boolean);
 return parts.length>0&&parts.every(fillerToken);
}

export function stripLeadingFillers(text:string){
 const original=originalBody(text);
 if(!original||isVoiceConfirmation(original)||isPureFiller(original))return original;
 let next=original,prev='';
 while(next&&next!==prev){
  prev=next;
  next=next.replace(leadSyllable,'').replace(leadPhrase,'').replace(/^[，,、。.\s]+/u,'').trim();
 }
 return next||original;
}

export function isIncompleteUtterance(text:string){
 const body=spokenBody(stripLeadingFillers(text)).replace(/[，,、\s]+$/u,'');
 if(!body||isVoiceConfirmation(body)||isVoiceStop(body)||isPureFiller(body))return false;
 return verbOnly.test(body)||trailing.test(body)||connector.test(body);
}

export function stitchUtterances(first:string,second:string){
 const left=stripLeadingFillers(first).replace(/[，,、。.\s]+$/u,'').trim();
 const right=stripLeadingFillers(second).replace(/^[，,、。.\s]+/u,'').trim();
 if(!left)return right;
 if(!right)return left;
 if(right.startsWith(left)||spokenBody(right).startsWith(spokenBody(left)))return right;
 return left+right;
}

export function prepareVoiceUtterance(text:string,{awaitingConfirmation=false}:{awaitingConfirmation?:boolean}={}){
 const raw=originalBody(text);
 if(!raw)return '';
 if(isVoiceConfirmation(raw)||awaitingConfirmation&&isVoiceConfirmation(stripLeadingFillers(raw)))
  return stripLeadingFillers(raw);
 if(isPureFiller(raw))return '';
 return stripLeadingFillers(raw);
}
