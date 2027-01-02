import {spokenApplication} from './spoken-application.js';
import {dangerousVoiceControl} from '../protocol/voice-control.js';
import {stripLeadingFillers} from '../protocol/voice-utterance.js';

// Only a complete question about the visible window, or a literal app
// opener, can leave the conversation lane. Neither grants a general step.
export function phoneWindowIntent(raw:string){
 if(!raw||raw.length>128||/[\p{C}\p{Zl}\p{Zp}]/u.test(raw))return;
 const text=stripLeadingFillers(raw);
 const words=text.normalize('NFKC').replace(/[\s，,。.!！?？、]/gu,'');
 if(dangerousVoiceControl.test(words)||/不|别|禁止|拒绝|无需|无须|没让|假设|假装|例如|为什么|有人说|怎么说|假使|请勿|不用|取消|改成|改为|然后|顺便|接着|如果|假如|举例|比如|我说|刚才说/u.test(words))return;
 if(/[“”「」‘’"']/u.test(raw))return;
 if(spokenApplication(text))return 'application' as const;
 if(/点击|按下|双击|帮我打开|请打开|切换到|填写|发给|写入|输入|复制|粘贴|确认|允许|批准|执行|操作一下/u.test(words))return;
 const surface=/(?:界面|页面|屏幕|窗口|画面|桌面|软件|应用|程序|网页|浏览器|app)/iu;
 const ask=/(?:什么|哪个|哪一个|哪里|哪儿|怎么样|怎么回事|干嘛|干吗|做啥|啥|能看[见到]|看得[见到]|看一下|看看|读一下|描述|介绍一下|解释一下)/u;
 if(surface.test(words)&&ask.test(words)&&
    /(?:现在|当前|此时|面前|眼前|这个|这里|这是什么|我的|我在|屏幕上|界面上|窗口里|看一下|看看|看得到|能看到)/u.test(words))return 'screen' as const;
 if(/^(?:请|麻烦)?(?:帮我)?(?:看看|看一下|说说|告诉我)?我(?:现在|当前)(?:正)?在(?:做什么|干嘛|干吗|干什么|做啥)$/u.test(words))return 'screen' as const;
}
