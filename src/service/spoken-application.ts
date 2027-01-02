import {dangerousVoiceControl} from '../protocol/voice-control.js';
import {narrationOnly} from './spoken-navigation.js';

// Only an entire, affirmative request may be resolved against the local app
// inventory. A missing bare name may still refer to a button in the window.
export function spokenApplication(speech:string){
 if(speech.length>104||/[\p{C}\p{Zl}\p{Zp}]/u.test(speech)||narrationOnly(speech))return;
 const phrase=speech.normalize('NFKC').trim().replace(/[。.!]+$/u,'').trim()
  .replace(/^(?:现在 *)?(?:请|麻烦|劳驾)? *(?:你 *)?(?:帮我|替我|给我|帮忙)? *(?:先|直接)? */u,'')
  .replace(/(?:一下)?(?:吧|啊|呀)$/u,'').trim();
 const action=/^(打开|启动|切换到|切换至|切换回|切回到|切到|切回|调出|点开)(?:一下)? *,? *(.+)$/u.exec(phrase);
 const inverse=/^(?:把|将) *(.+?) *(打开|启动|调出来|切到前台|切换到前台)(?:一下)?$/u.exec(phrase);
 if(!action&&!inverse)return;
 const token=(action?.[2]??inverse![1]!).trim().replace(/一下$/u,'').trim();
 // Keep version labels, English names ending in "app", and names such as
 // 应用宝 intact. Only strip an app qualifier at a clear word boundary.
 const label=token.replace(/^(?:应用程序 *|(?:应用|软件) +)/u,'')
  .replace(/ *(?:这个)?(?:应用程序|应用|软件|客户端)$/u,'')
  .replace(/(?<=\p{Script=Han}) *(?:这个 *)?app$/iu,'').trim().replace(/ +/gu,' ');
 // Keep the spaces for literal lookup. A spelled initialism can also have
 // pauses between letters, but a list of words must not become an app name.
 const name=/^[A-Za-z](?:[ 、,]+[A-Za-z]){2,15}$/u.test(label)?label.replace(/[ 、,]+/gu,' '):label;
 const joined=name.replace(/ /gu,'');
 if(!/^[\p{L}\p{N}][\p{L}\p{N} _-]{0,63}$/u.test(name)||dangerousVoiceControl.test(name)||dangerousVoiceControl.test(joined)||
    /也许|然后|并且|顺便|同时|接着|再(?:去|帮|开|点|把)|或者|一下再|还有|而且|不对|算了|取消|改口|说错|应用程序|窗口|侧[边]?栏|工具栏|菜单|按钮|标签页|页面|网页|输入框|设置页|(?:点击|点开|打开|切换|切到|切回|启动|输入|粘贴|复制)/u.test(joined))return;
 return {name,explicit:token!==label||action?.[1]==='启动'||!!inverse||/v *\d+$/iu.test(name)};
}
