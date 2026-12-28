// Shared only for utterance classification. A preview cannot authorize a step.
export const question=/[?？]|吗|什么|怎么|呢|如何|是否|如果|假如|能否|可否|哪个|哪些|哪里|在哪|怎样|能不能|可不可以|会不会|请问|教我|解释|告诉我|举例|复述|引用|这句话|的意思/u;
export const stop=/^(?:[嗯唔啊呃额哦噢]{1,4}[,。!]?)?(?:请)?(?:先)?(?:停下来|停下|停住|暂停|停止|停|取消|等一下|等等|等会儿?|别动|别操作|别再操作|算了|不用了|不对)(?:一下|操作|执行|吧)?(?=$|[,。!]|不要|别)/u;
export const end=/[。.!！]+$/u;
export const keep=/^(?:(?:改一下|改口|不对)[,。!])?(?:请)?(?:先)?保持(?:原样|不动|现状|(?:现在|目前)?这样)(?=$|[,。!])/u;
// A prohibition alone may introduce a correction or a question. Require a
// second, complete instruction to leave the current view unchanged. Neither
// a named control nor a fragment of a longer utterance is evidence of a stop.
export function leaveUnchanged(text:string){
 const parts=text.split(/[,。!;]/u);
 if(parts.length!==2||/然后|接着|同时|改为|而是|帮我|告诉|读取|说明|解释|转述|引用|请问|再去|但是|并且|的话/u.test(text))return false;
 const [first,second]=parts;
 return /^(?:请)?(?:先)?(?:不要|不用|不必|不许|勿|别|禁止)(?:再|继续)?(?:点击|点按|单击|选择|切换|按下|操作|执行|打开|关闭|输入|填写|滚动|移动)[\p{L}\p{N}]{0,30}$/u.test(first!)&&
  /^(?:请)?(?:继续)?保持(?:原样|现状|不动|(?:现在|目前)这样|(?:当前|现在|原来)的?(?:状态|页面|界面|窗口|视图)(?:不变)?)$/u.test(second!);
}
const noFurtherAction=/^(?:请)?(?:不要|不用|不必|勿|别)(?:再|继续|再继续)?(?:操作|执行)(?:了)?$/u;
// Fold only ASCII case for matching. Receipts and refreshed controls still
// have to carry the exact label originally observed in the window.
export const clean=(s:string)=>s.normalize('NFKC').replace(/\s+/gu,'').replace(/[A-Z]/gu,c=>c.toLowerCase());

// A prefix is sufficient to block an operation, but never sufficient to
// skip observing a correction, an explanation or a second instruction.
export function pureNavigationStop(speech:string){
 const text=clean(speech).replace(end,'');
 if(!text||text.length>320||question.test(text))return false;
 if(leaveUnchanged(text))return true;
 const prefix=keep.exec(text)?.[0]??stop.exec(text)?.[0];
 if(!prefix)return false;
 const rest=text.slice(prefix.length).replace(/^[,。!]/u,'');
 return !rest||keep.exec(rest)?.[0]===rest||noFurtherAction.test(rest);
}
