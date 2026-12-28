import {z} from 'zod';
import {dangerousVoiceControl} from './voice-control.js';

// The hint is sent only in the authenticated foreground-assist channel.
// Restrict controls to UI vocabulary: a clickable label can itself be a
// contact name, message preview, file name, or the title of a document.
const navigation=/^(?:(?:显示|隐藏|展开|收起|折叠|切换到)?(?:左侧|右侧|顶部|底部)?(?:侧边栏|边栏|侧栏|工具栏|菜单栏|导航栏|标签页|列表|面板|详情|预览|目录|历史记录|书签|收藏夹)|日历|外观|通用|语言|快捷键|搜索|筛选|排序|返回|前进|后退|上一步|下一步|上一页|下一页|首页|刷新|缩放|放大|缩小|全屏|退出全屏|列表视图|网格视图|图标视图|分栏视图|(?:(?:show|hide|expand|collapse) )?(?:sidebar|toolbar|navigation|bookmarks|history|preview|details|list view|grid view)|back|forward|search|filter|refresh|sort|next page|previous page)$/iu;
const privateOrAction=/账号|签到|付款|支付|证书|认证|令牌|隐私|密码|密钥|钥匙串|保密|远程|终端|(?:打开|点击|选择|确认|取消|停止|输入|切换|发送|删除|关闭)|secret|secure|password|authenticator|token|keychain|terminal|\b(?:open|click|select|confirm|cancel|stop|type)\b/iu;
const app=/^[\p{L}][\p{L}0-9]*(?: [\p{L}0-9]+){0,2}$/u;
export function safeAppWord(s:string){
 return s.length>=2&&s.length<=24&&s===s.normalize('NFKC')&&app.test(s)&&!/[0-9]{3}/u.test(s)&&
  !privateOrAction.test(s.replace(/ /gu,''))&&!privateOrAction.test(s)&&!dangerousVoiceControl.test(s);
}
export const safeControlWord=(s:string)=>navigation.test(s)&&!dangerousVoiceControl.test(s);
export const voiceVocabulary=z.strictObject({
 apps:z.array(z.string().max(24).refine(safeAppWord)).max(20),
 controls:z.array(z.string().max(24).refine(safeControlWord)).max(16)
});
export type VoiceVocabulary=z.infer<typeof voiceVocabulary>;
type Route={provider?:string;baseUrl?:string;model?:string;shareVocabulary?:boolean};

export function vocabularyRoute(profile:Route):'local'|'remote'|undefined{
 try{
  const url=new URL(profile.baseUrl??'');
  if(url.username||url.password||url.hash||url.search)return;
  const socket=profile.provider==='volcengine';
  if(!socket&&(profile.provider??'whisper')!=='whisper')return;
  const secure=socket?'wss:':'https:';
  if(url.protocol!==secure&&url.protocol!==(socket?'ws:':'http:'))return;
  if(['127.0.0.1','[::1]','localhost'].includes(url.hostname))return 'local';
  if(url.protocol===secure)return 'remote';
 }catch{return;}
}
export function vocabularyAllowed(profile:Route){
 const route=vocabularyRoute(profile);
 return route==='local'||route==='remote'&&profile.shareVocabulary===true;
}

// Reserve space for both controls and app names. The streaming recognizer
// truncates at its own token limit. Never include personal words here.
export function vocabularyHints(profile:Route,words?:VoiceVocabulary){
 if(!words||!vocabularyAllowed(profile))return [];
 const valid=voiceVocabulary.safeParse(words);
 if(!valid.success)return [];
 const {apps,controls}=valid.data;
 const seen=new Set<string>(),out:string[]=[];
 let remaining=90;
 for(const word of [...apps.slice(0,4),...controls.slice(0,6),...apps.slice(4),...controls.slice(6)]){
  const key=word.toLowerCase().replace(/ /gu,'');
  if(seen.has(key)||remaining<word.length)continue;
  seen.add(key);out.push(word);remaining-=word.length+1;
 }
 return out;
}
