import {pinyin} from 'pinyin-pro';
import {asksToSend,manualSendHint} from '../protocol/manual-send.js';
import {sensitiveEntry} from './spoken-entry.js';

type MessageDraft={app?:string;name?:string;text?:string};
const current=/^(?:当前|这个|本)(?:会话|对话|聊天|聊天窗口)$/u;
const verb=/发送?\s*(?:一?(?:个|条|则|段))?(?:文字|文本)?(?:消息|信息|私信|短信)/u;
const message=new RegExp(String.raw`^(?:(?:给|向)\s*(.{1,44}?)\s*[，,]?\s*)?`+verb.source+'(.*)$','u');
const location=new RegExp(String.raw`^(?:在|用)(.{1,40}?)(?:里面|里|中|上)?[，,\s]*(?:帮我|替我)?(?=给|向|`+verb.source+')','u');
const intro=/^(?:就说|说|告诉[他她]|(?:消息)?(?:内容|正文)(?:是|为)?)\s*[，,：:]?\s*/u;
const quoted=/^(?:“(.*)”|「(.*)」|『(.*)』|"(.*)")[。.]?$/u;
const ending=/(?:消息|内容|正文)?(?:的)?(?:后面|末尾|最后|结尾)(?:再)?(?:带上|附上|加上|追加|添加)/u;
const suffix=new RegExp(ending.source+String.raw`\s*[：:]?\s*(\[[^\[\]]{1,32}\]|【[^【】]{1,32}】|（[^（）]{1,32}）|\([^()]{1,32}\)|“[^“”]{1,32}”|「[^「」]{1,32}」|"[^"]{1,32}")[。.]?$`,'u');
// Dictation may spell out the delimiters. Only interpret a complete,
// explicitly appended pair. Never substitute words in the body or name.
const spokenTag=new RegExp(ending.source+String.raw`\s*[，,：:]?\s*左(中|方)括号\s*[，,]?\s*([\p{L}\p{N}_-]{1,32})\s*[，,]?\s*右\1括号[。.]?$`,'u');

const compact=(s:string)=>s.normalize('NFKC').replace(/\s+/gu,'');
const chatSounds=new Set(['会话','对话','聊天'].map(word=>pinyin(word,{toneType:'num'})));
function currentPrefix(command:string){
 const exact=/^在(?:当前|这个|本)(?:会话|对话|聊天窗口|聊天)(?:里面|里|中)?[，,\s]*/u.exec(command);
 if(exact)return exact[0];
 // Only recover the UI noun in a complete current-chat dictation prefix.
 // Never resolve an app, a recipient, the action or the body by sound.
 const prefix=/^[在再](?:当前|这个)(\p{Script=Han}{2})(?:里面|里|中)[，,\s]*(?=发送?(?:一条)?(?:消息|信息)[，,\s]*(?:就说|说|内容|正文))/u.exec(command);
 if(prefix&&chatSounds.has(pinyin(prefix[1]!,{toneType:'num'})))return prefix[0];
}
function recipient(raw:string){
 const name=raw.trim().replace(/^(?:【([^【】]+)】|「([^「」]+)」|“([^“”]+)”)$/u,'$1$2$3').trim();
 const token=compact(name);
 if(!/^[\p{L}\p{N}][\p{L}\p{N}\p{M} ·._-]{0,39}$/u.test(name)||sensitiveEntry(name)||
    /[\p{L}\p{N}](?:和|跟|与|及|或)[\p{L}\p{N}]|\p{Script=Han} +\p{Script=Han}|\b(?:and|or)\b/iu.test(name)||
    /然后|再给|同时|分别|一起|顺便|还有|以及|或者|所有|大家|群发|抄送|帮我|给我|不要|别发|取消|转发|发给|回复|打开|点击|切换|(?:别|勿|不|没|未|暂缓|拒绝|禁止|不必|不用|不许|不再|不想|不得|还没有|自动)$/u.test(token)||
    /^(?:谁|哪位|他|她|它|我|你|他们|她们|同事们|所有人|对方|上一个|下一个|这个人|那个人|群里|全体)$/u.test(token))return;
 return name;
}

// ASR sometimes puts one comma before a service role. Only join a
// functional title in the recipient slot before the message verb. Two
// names, a quoted literal, an app and the following dictation stay intact.
const servicePause=/^(\p{Script=Han}{2,16}(?:传输|中转|整理|归档|收集|管理|查询|提醒|通知|统计|汇总|推送|播报|翻译|问答)) *[，,] *(助手|小助手|助理|机器人|服务号)$/u;
function pausedService(raw:string){
 const parts=servicePause.exec(raw.trim());
 if(!parts||!recipient(parts[1]!)||/别|勿|不|没|未|暂停|停止|全体|全部|全员|群组|再发|另给|同时|改成|改为|说错|改口/u.test(parts[1]!))return;
 return recipient(parts[1]!+parts[2]!);
}

function literal(raw:string){
 const match=quoted.exec(raw);
 if(match)return match.slice(1).find(v=>v!==undefined);
 if(/^[“「『"]|[”」』"]$/u.test(raw))return;
 return raw;
}

function messageParts(speech:string){
 if(speech.length>700||/[\p{C}\p{Zl}\p{Zp}]/u.test(speech))return;
 const command=speech.trim().replace(/^(?:现在)?(?:请|麻烦|劳驾)?(?:你)?(?:帮我|替我)?(?:直接)?\s*/u,'');
 const here=currentPrefix(command);
 const where=here?undefined:location.exec(command);
 const match=message.exec(command.slice(here?.length??where?.[0].length??0));
 if(match)return {here,where,match};
}

const inquiry=/^(?:吗|呢|了|的|时|是什么意思|之前|之后|[？?]|[，,]?\s*(?:怎么|如何|能否|是否|为什么|为何|能不能|能撤回|可以撤回|有没有|给谁))/u;

// Replace only an unambiguous, single time in a self-corrected dictation.
// Never rewrite a quoted message, an app, a contact or an earlier turn.
const clockTime=/(?:[01]?\d|2[0-3]|[零〇一二两三四五六七八九十]{1,3})点(?:半|[一三]刻|(?:[0-5]?\d|[零一二三四五六七八九十]{1,3})分)?/gu;
export function reviseDictation(text:string){
 if(!/(?:不对|说错了)/u.test(text)||/["“”「」『』]/u.test(text))return text;
 const match=/^(.+?)[，,。…\s]+(?:不对|说错了)[，,。…\s]*(?:改成|改为)([^，,。!！\s]+)([。!！]?)$/u.exec(text);
 if(!match)return text;
 const [,original,replacement,end]=match;
 const times=[...original!.matchAll(clockTime)];
 if(times.length!==1||replacement!.match(clockTime)?.[0]!==replacement)return text;
 const time=times[0]!;
 const before=original!.slice(0,time.index),after=original!.slice(time.index+time[0].length);
 if(/[\d零〇一二两三四五六七八九十]$/u.test(before)||/^[\d零〇一二两三四五六七八九十]|^[半刻分]/u.test(after))return text;
 return before+replacement+after+end;
}

function parseDraft(parts:NonNullable<ReturnType<typeof messageParts>>):MessageDraft|undefined{
 const {here,where,match}=parts;
 if(here&&match[1])return;
 let target=match[1],tail=match[2]!.trim();
 if(tail.startsWith('给')){
  if(target||here)return;
  const to=/^给\s*(.{1,44}?)(?=[，,：:。!！]|就说|说|(?:消息)?(?:内容|正文)[是为]|$)(.*)$/u.exec(tail);
  if(!to)return;
  target=to[1];tail=to[2]!.trim();
 }
 const draft:MessageDraft={};
 const qualified=target&&/^(.+?)(?:里面|里|中)的(.+)$/u.exec(target);
 if(qualified&&where)return;
 if(qualified||where){
  const app=recipient(qualified?qualified[1]!:where![1]!);
  if(!app)return;
  // A failed current-chat correction must never become an app selector.
  if(where&&(/^(?:当前|这个|本)(?:..|聊天窗口)$/u.test(app)||app.length===2&&chatSounds.has(pinyin(app,{toneType:'num'}))))return;
  draft.app=app;
  if(qualified)target=qualified[2];
 }
 if(target&&!current.test(target)){
  const name=recipient(target)??(match[1]?pausedService(target):undefined);
  if(!name)return;
  draft.name=name;
 }
 if(/^(?:吧)?[。.!！]?$/u.test(tail))return draft;
 const rest=tail.replace(/^[。，,：:]\s*/u,'');
 const body=reviseDictation(rest.replace(intro,''));
 const explicit=rest!==body||/^[:：]/u.test(tail)||quoted.test(rest);
 // ASR may omit punctuation. Accept continuous dictation only after a
 // named recipient, never interpret a question about sending as a body.
 if(!explicit&&(!draft.name&&!/^[，,]/u.test(tail)||inquiry.test(tail)||
    /^(?:收件人|接收人|收信人|接收方|对象|给|向|跟|对.{1,40}说|功能|失败|成功|按钮|记录|页面|应该|可以吗|要不要)/u.test(rest)))return;
 if(!body||/^[。.!！…]+$/u.test(body))return draft;
 const spelled=spokenTag.exec(body);
 if(spelled&&spelled[2]!.includes('括号'))return;
 const last=spelled??suffix.exec(body);
 const raw=last?body.slice(0,last.index).trimEnd().replace(/[，,]$/u,'').trimEnd():body;
 if(!raw&&last)return draft;
 if(ending.test(raw))return;
 const content=literal(raw),tag=spelled?'['+spelled[2]+']':last?literal(last[1]!):'';
 if(!content?.trim()||tag===undefined)return;
 const text=content+tag;
 // A past-tense report in a literal message is not an instruction to
 // operate a button. Keep both the original text and sensitive-data checks.
 const checks=text.normalize('NFKC')
  .replace(/(消息|信息|短信|私信|邮件|通知)的?(?:发送|回复)(?=测试|功能|流程|演示|记录|状态|时间|结果|性能|速度)/gu,'$1')
  .replace(/(?:无需|不必|不用|不需要)(?:再)?回复(?=$|[\s\p{P}])/gu,'');
 const normalized=compact(checks);
 const reported=checks.replace(/(?:提交|发送)(?=了|过(?!来|去|程))/gu,'');
 if(text.length>500||sensitiveEntry(reported)||!/[^\p{P}\s]/u.test(text)||
    /(?:https?:|www\.)|@|(?:\d[ -]?){6,}|保密|机密|隐私|手机号|安全码|信用卡|收款码/iu.test(normalized)||
    /发给|发出|转发|群发|抄送|再发|也发|发(?:个|一条|条|则)?(?:消息|短信|私信)|回复|点击|按下|回车|打开|粘贴|切换|然后|接着|同时|顺便|再给|再把|并且|另外给|告诉(?:他|她|他们)|取消|算了|改口|不对|说错|重新发|先别|不要发|别发|不发|不用发|暂停|停止/u.test(normalized)||
    /^(?:给|向|帮我|替我|请帮|写一|生成|随便|问一下|问问|告诉|如果|例如|比如|引用|转述|复述|解释|朗读|举例|别|不要|不用|不是|吗|呢|叫你|这句话)/u.test(normalized))return;
 return {...draft,text};
}

export function spokenMessage(speech:string):MessageDraft|undefined{
 const parts=messageParts(speech);
 if(parts)return parseDraft(parts);
}

// An unresolvable message must never turn into a screen question or a
// generic action. This fallback confers no right to write or send.
export function messageRoute(speech:string):{draft?:MessageDraft;hint:string;clarify?:true}|undefined{
 const parts=messageParts(speech);
 if(!parts)return asksToSend(speech)?{hint:manualSendHint}:undefined;
 const draft=parseDraft(parts);
 if(draft){
  if(draft.text||draft.name||!draft.app&&asksToSend(speech))return {draft,hint:manualSendHint};
  return {clarify:true,hint:'想发什么？请说「发消息说」并接上正文。已有草稿请核对后手动发送。'};
 }
 if(inquiry.test(parts.match[2]!.trim()))return;
 return {clarify:true,hint:'未写入或发送。请打开目标会话，说「发消息说」并接上完整正文。'};
}
