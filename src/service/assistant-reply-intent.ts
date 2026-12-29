import type {DailyMessageAttention} from '../protocol/assistant-daily-types.js';
import {requestFacts} from './assistant-priority.js';

const accessAction=/(?:开通|开放|申请|授予|申请开|提供|增加|给|加|要|开个?|放开|延长|收回|回收|调整|关闭|能否|是否|可否|行吗|可以吗)/u;
const accessObject=/(?:权限|访问权|读写权|管理员(?:角色|账号)|白名单|访问范围|账号权限|[Rr][Bb][Aa][Cc])/u;
export function accessRequest(body:string){
 const text=body.replace(/\s+/gu,'');
 if(!accessObject.test(text)||!accessAction.test(text))return;
 if(/(?:权限|访问权).{0,6}(?:不足|报错|异常|失效|失败)|没有权限.{0,6}怎么办/u.test(text)&&!/(?:申请|开通|开放|能否给|能给|增加|授予)/u.test(text))return;
 const scoped=/(?:仅限|限定在|仅开放|仅需|只开|只需|指定的?)(?:访问|开通)?[\p{L}\d_-]{1,24}(?:库|目录|模块|表|项目|环境|接口|空间)|(?:范围|清单)[为是：:]|[\w.-]+\/[\w.-]+/u.test(text);
 const level=/只读|仅查看|读写|可写|写入|管理权限|管理员|只看|仅可读|编辑权限|查看权限|查询权限/u.test(text);
 const expires=/到期|有效期|截止|[限为开]期|临时.{0,4}(?:天|周|个月)|(?:到|至).{0,8}(?:月|号|日|周|点|月底|结束)|[一二三四五六七八九十两\d]+个?(?:天|周|小时|月)(?!前)/u.test(text);
 const named=/(?:名单|账号清单|人员清单|工号|申请人[：:]|开给[\p{L}\d_-]{2,10}[，。；])/u.test(text);
 const asset=/代码|仓库|代码库|源码|分支/u.test(text)?'代码库':/数据库|数据表|数据集/u.test(text)?'数据':/目录|文件夹|文件/u.test(text)?'目录':'资源';
 return {scoped,level,expires,named,asset};
}

/** Route only unambiguous, low-information acknowledgements locally. Short questions can still require a decision. */
export function simpleReply(attention:DailyMessageAttention){
 const text=attention.text.replace(/\s+/gu,'');
 if(/^(?:在[吗么]|有空吗|忙吗|忙不忙|方便吗|在不在|你好|您好|辛苦了|谢谢|谢谢你|好的?|收到|明白了?|了解了?|早上好|下午好)[呀呢哈啊哦吗？?！!。]*$/u.test(text))return true;
 if(accessRequest(text)||attention.kind==='invitation'||attention.kind==='deadline'||
  /[?？]|能否|是否|可否|同意|批准|审批|决定|签字|确认(?!收到|收悉)|反馈|帮忙|请.{0,4}(?:看|定|评|选|发我|给我)|另外|还需要|并(?:请|在|于|提供|提交|安排|处理)/u.test(text))return false;
 const facts=requestFacts(attention);
 return facts.passive&&!facts.blocked&&!facts.hasLimit||attention.kind==='schedule'&&!facts.request||
  /^(?:.*[，。])?(?:请)?(?:确认收到|收到(?:后)?请?回复[“「'"]?收到[”」'"]?|回复[“「'"]?收到[”」'"]?)[。！!]*$/u.test(text);
}

export function accessReplies(text:string,brief:boolean,please:string){
 const facts=accessRequest(text);
 if(!facts)return;
 const {scoped,level,expires,named,asset}=facts;
 const scope=asset==='代码库'?'具体要看哪些代码库？':asset==='数据'?'具体要访问哪些数据？':asset==='目录'?'具体要访问哪些目录？':'要开哪些资源的权限？';
 const questions=[
  !scoped&&!level?scope.slice(0,-1)+'，只读够吗？':!scoped?scope:!level?'只读权限够吗？':'',
  !named&&!expires?'具体开给哪几个人，用到什么时候？':!named?'具体开给哪几个人？':!expires?'权限需要保留到什么时候？':'',
  '申请走到哪一步了，谁负责到期回收？',
  '这次申请的审批记录发我看下。',
 ].filter(Boolean);
 if(/收回|回收|撤销|关闭/u.test(text))return ['具体要收回哪些人的权限？','回收后会影响哪些工作？'];
 return questions.slice(0,2).map(q=>!brief&&please?please+'确认下，'+q:q);
}

// Source text is never a permission to grant access. A valid question must
// address a missing access condition, not just be grammatical.
export function relevantAccessDraft(reply:string,source:string){
 const facts=accessRequest(source);
 if(!facts)return true;
 if(!/权限|访问|范围|名单|库|模块|账号|人员|开给|给谁|哪些人|几个人|几位|哪些.{0,6}(?:项目|数据|接口|文件)|目录|只读|读写|时限|期限|用到|多长时间|回收|收回|撤销|审批|申请单|工单|到期/u.test(reply))return false;
 if(/(?:可以|同意|批准|直接|先给|就给|帮.{0,6}|允许|尽快|马上|请|麻烦)(?:你们?|他们|大家|先|直接|去|给)*?(?:开|加|放|授|给|收回|撤销)|(?:开通|开放|开好|加上|开权限|授权)(?:吧|就行|好了|后|了)|不用走|免审批/u.test(reply))return false;
 if(facts.level&&/只读.{0,5}(?:够|行|能|可以)|(?:需要|要).{0,4}(?:哪种|什么).{0,2}权限/u.test(reply))return false;
 if(facts.scoped&&/哪[些个几].{0,6}(?:库|目录|资源|模块|表)/u.test(reply))return false;
 if(facts.named&&/哪[些几].{0,2}人|给谁|名单发/u.test(reply))return false;
 return !(facts.expires&&/(?:到|用到|开到)什么时|多久|多长时间|期限是/u.test(reply));
}
