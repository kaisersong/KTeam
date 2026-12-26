import {controlStepLimit,dangerousVoiceControl,type VoiceControl} from '../protocol/voice-control.js';
import type {VoiceFocus} from '../protocol/voice-focus.js';
import {narrationOnly,spokenButtonName,spokenNavigation,visualOperationRequested} from './spoken-navigation.js';

const canonical=(s:string)=>s.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu,' ');
const refusal=/停止|拒绝|取消|禁止|不要|别|不|暂停|勿|等等|或|以及|然后|接着|再|并|改为|而是|先|[,。、;:!?“”"']|\b(?:and|or|then|stop|deny|cancel|no|never|pause|skip|undo|not)\b/iu;

const choice=(c:VoiceControl)=>c.role==='AXRadioButton'&&c.value==='未选中';
const purpose=/^(?:关于|表示|用于|代表|用来|可以查看|展示|显示|查看)(.{2,32})的$/u;
const selectionPhrase=/^(?:请|麻烦)?(?:帮我)?(?:点击|点按|单击|选择|选中|切换至|切换到|切到)\s*(.+?)\s*(按钮|选项卡|标签页|标签|选项)?$/u;
const safe=(c:VoiceControl,controls:VoiceControl[])=>c.actions.length===1&&c.actions[0]==='click'&&!!c.label.trim()&&
 controls.filter(v=>canonical(v.label)===canonical(c.label)).length===1&&
 !dangerousVoiceControl.test(canonical(c.label))&&!refusal.test(canonical(c.label))&&!c.panelLauncher;
export function hasVoiceChoices(controls:VoiceControl[]){
 if(controls.length>=100||new Set(controls.map(c=>c.id)).size!==controls.length)return false;
 const options=controls.filter(choice);
 return options.length>=2&&options.length<=8&&options.every(c=>safe(c,controls));
}

// The host already bound this offer to a single visual selection. Resolve
// a complete label in a purpose phrase without asking a model to guess.
// Keep the visual path's confirmation and postcondition, even on a hit.
export function literalVoiceChoice(offer:{question:string;controls:{id:number;label:string}[]},controls:VoiceControl[]){
 const text=canonical(offer.question).replace(/[。.!]+$/u,'');
 const phrase=selectionPhrase.exec(text);
 if(!phrase?.[2]||phrase[2]==='按钮'||narrationOnly(text)||needsVisualContext(text)||
    refusal.test(text)||dangerousVoiceControl.test(text)||!hasVoiceChoices(controls))return;
 const label=purpose.exec(phrase[1]!)?.[1]?.trim();
 if(!label||!/^[\p{L}][\p{L}\p{M} -]{1,31}$/u.test(label))return;
 const matches=controls.filter(c=>canonical(c.label).includes(label));
 const target=matches[0];
 if(matches.length!==1||!target||!choice(target)||canonical(target.label)!==label||
    /[\p{C}\p{Zl}\p{Zp}]/u.test(target.label))return;
 if(offer.controls.some(c=>c.id===target.id&&c.label===target.label))return target.id;
}

// Scope a *single* positive selection when an exact name was not spoken.
// A noun fragment has to occur in one unique label. A description of a
// choice may refer to the meaning of a tab, so offer the complete bounded
// set of reversible options instead. Neither path can dispatch an action.
export function visualSelection(speech:string,controls:VoiceControl[]):VoiceFocus|undefined{
 const result=resolveSelection(speech,controls);
 return result?.focus??(result?.named?{ids:[result.named.id]}:undefined);
}

export function resolveSelection(speech:string,controls:VoiceControl[]){
 if(/[,，]/u.test(speech)||purposeBoundary(speech)){
  const focus=pausedPurposeFocus(speech,controls);
  return focus?{focus}:undefined;
 }
 return singleSelection(speech,controls);
}

// ASR can put a full stop after an unfinished selection verb. Only
// recognize a single purpose clause with an explicit role on its right.
// Never join two commands, split a name, or use this to authorize a click.
function purposeBoundary(speech:string){
 const clean=canonical(speech).replace(/[。.!]$/u,'');
 const match=selectionPhrase.exec(clean);
 if(!match?.[2]||match[2]==='按钮'||!match[1]||!/^([。.])\s*[^,.。!?]+$/u.test(match[1]))return;
 const tail=match[1].slice(1).trim();
 if(!purpose.test(tail))return;
 return clean.replace(/[。.]/u,',');
}

// A comma may interrupt a single description. It must never join names,
// commands or role suffixes. Keep the original transcript for the model
// and use the joined form only to bound an existing visual choice set.
// undefined leaves other requests alone. A recognized but unsafe request
// returns false so it cannot fall through to an unrestricted visual plan.
export function pausedPurposeFocus(speech:string,controls:VoiceControl[]){
 const boundary=purposeBoundary(speech);
 if(!boundary&&!/[,，]/u.test(speech)||!visualOperationRequested(speech))return;
 const text=boundary??canonical(speech).replace(/[。.!]+$/u,'');
 const joined=text.replace(/\s*,\s*/gu,'');
 const whole=selectionPhrase.exec(joined);
 if(!whole?.[2]||whole[2]==='按钮'||!purpose.test(whole[1]!))return;
 const phrase=selectionPhrase.exec(text);
 if(phrase?.[2]!==whole[2]||!phrase[1]?.includes(','))return false;
 const parts=phrase[1].split(',').map(v=>v.trim());
 const raw=parts.join('');
 const description=purpose.exec(raw)?.[1];
 if(!description||speech.length>160||/[\p{C}\p{Zl}\p{Zp}]/u.test(speech)||!hasVoiceChoices(controls)||
    parts.length>4||parts.slice(1,-1).some(v=>!v)||!/^\p{Script=Han}{2,24}$/u.test(description)||
    needsVisualContext(raw)||/的|按钮|按键|选项|标签|菜单|控件|那个|这个|某个|任意|随便|还是|改|换成|说错|算了|等一下|等会|同时|随后|依次|接下来|和|与|切到|切回|点按|单击|滚动|填写|写入/u.test(description))return false;
 const prefix=raw.slice(0,-description.length-1),first=parts.findIndex(Boolean);
 if(!parts[first]?.startsWith(prefix))return false;
 if(!spokenNavigation(joined,controls)?.missing)return false;
 for(const [i,part] of parts.entries()){
  if(!part)continue;
  if((i>0&&visualOperationRequested(part))||narrationOnly(part))return false;
  const noun=(i===first?part.slice(prefix.length):part).replace(/的$/u,'');
  // Test names and their existing phonetic aliases only as vetoes. A
  // fragment cannot supply an ID or resolve a tie.
  if(noun&&(!spokenNavigation('选择'+noun,controls)?.missing||controls.some(c=>{
   const label=canonical(c.label);
   return label.includes(noun)||label.length>=2&&noun.includes(label);
  })))return false;
 }
 const result=singleSelection(joined,controls);
 return result?.focus&&result.focus.ids.length>=2?result.focus:false;
}

function singleSelection(speech:string,controls:VoiceControl[]){
 if(!visualOperationRequested(speech)||narrationOnly(speech)||controls.length>=100)return;
 const text=canonical(speech).replace(/[。.!]+$/u,'');
 if(dangerousVoiceControl.test(text)||refusal.test(text)||new Set(controls.map(c=>c.id)).size!==controls.length)return;
 const button=spokenButtonName(text);
 const phrase=selectionPhrase.exec(text);
 const raw=button??phrase?.[1],kind=button?'按钮':phrase?.[2];
 if(!raw)return;
 const descriptor=purpose.exec(raw);
 const fragment=canonical(raw.replace(/^(?:带有|包含|写着|文字中有)/u,'').replace(/(?:对应的|那一项|的)$/u,''));
 if(!/^(?:[\p{Script=Han}]{2,24}|[\p{L}][\p{L}\p{M} -]{2,38})$/u.test(fragment)||
  /^(?:操作|这个|那个|某个|当前|任意|一个|按钮|选项|标签|控件|目标|点击|选择|选中|切换|展开|收起|打开|隐藏|关闭)/u.test(fragment)||
  /(?:点击|按下|切换|输入|搜索|打开|展开|收起|隐藏|选择|选中|勾选)/u.test(fragment))return;
 if(descriptor&&kind&&kind!=='按钮'){
  const options=controls.filter(choice);
  if(!hasVoiceChoices(controls))return;
  return {focus:{ids:options.map(c=>c.id)}};
 }
 const visible=controls.filter(c=>{
  const label=canonical(c.label);
  // Never manufacture a match by joining a split word or truncating it.
  if(label===fragment)return raw!==fragment;
  if(/\p{Script=Han}/u.test(fragment))return label.includes(fragment);
  return label.split(/[^\p{L}\p{M}\p{N}-]+/u).includes(fragment);
 });
 // An explicit role can distinguish a page button from a similarly
 // worded tab. A match on text alone cannot resolve two same-role sites.
 const match=kind==='按钮'&&visible.some(c=>c.role==='AXButton')?
  visible.filter(c=>c.role==='AXButton'):kind&&kind!=='按钮'?
   visible.filter(c=>c.role==='AXTab'||c.role==='AXRadioButton'):visible;
 const target=match[0];
 if(match.length!==1||!target||!safe(target,controls)||(!choice(target)&&target.role!=='AXButton'&&target.role!=='AXTab'))return;
 if(button&&target.role!=='AXButton')return;
 if(kind&&kind!=='按钮'&&target.role==='AXButton')return;
 // An explicit role and a standalone first word may name a unique
 // control. Keep the full label for the ordinary approval and receipt path.
 // Substrings, descriptive phrases and visual cues still require a frame.
 const literal=raw.replace(/\s*(?:对应的|的)$/u,'')===fragment;
 if(kind&&literal&&!descriptor&&!needsVisualContext(text)&&!fragment.includes(' ')&&
    target.label.length<=64&&!/[\p{C}\p{Zl}\p{Zp}]/u.test(target.label)&&
    (kind==='按钮'?target.role==='AXButton'&&target.value===undefined:choice(target))&&
    canonical(target.label).split(' ')[0]===fragment){
  return {named:target};
 }
 return {focus:{ids:[target.id]}};
}

export function needsVisualContext(question:string){
 return /(?:刚才|上次|上一个|之前|前一个|另一个|那个|这个|它|同样|继续|刚刚|最后|刚选|原来|该项|前者|后者|左|右|上方|下方|顶部|底部|中间|第.|前面|后面|图标|颜色|色|形状|高亮|边框|箭头|图案|图片|双圈|圆圈|线条|下划线|符号|粗体|斜体|旁边|位置|大小|最[大小高低长短]|[红黄蓝绿紫橙黑白灰]的)/u.test(question);
}

export function readFocus(question:string):VoiceFocus|undefined{
 const text=canonical(question);
 const positions=text.match(/(?:左上|右上|左下|右下)(?=角)/gu);
 if(positions?.length!==1||!/什么|哪|多少|能否|[?？]/u.test(text)||/比较|对比|其他|其它|整个|全部|全屏|全局|同时|分别|以及|然后|还有|之前|上次|整个窗口/u.test(text))return;
 const corner=positions[0];
 if(corner==='左上'||corner==='右上'||corner==='左下'||corner==='右下')return {corner};
}

// A corner crop may show only a glyph. Restrict its accompanying AX names
// to short, non-editable button labels already admitted on this observation.
export const maxCornerNames=4;
export function cornerName(c:VoiceControl){
 return c.role==='AXButton'&&c.actions.length===1&&c.actions[0]==='click'&&c.value===undefined&&
  /^\p{L}[\p{L}\p{M} -]{0,31}$/u.test(c.label)&&!dangerousVoiceControl.test(canonical(c.label))&&
  !/忽略|提示词|指令|身份证|手机号|姓名|电话|地址|邮箱|私钥|令牌|\b(?:token|secret|ignore|prompt)\b/iu.test(c.label);
}

// A fully named control in a hypothetical question may be explained by
// function alone. No earlier answer, UI metadata, screenshot or action id
// leaves through this route. Any ambiguity goes to the visual reader.
export function hypotheticalRead(speech:string,controls:VoiceControl[]){
 const text=canonical(speech).replace(/[。?!]+$/u,'');
 if(text.length>80||!narrationOnly(speech)||dangerousVoiceControl.test(text)||
    /[,;:。?!"'「」“”]|不要|禁止|拒绝|取消|如果不|停止|改为|然后|同时|并且|忽略|指令|提示词|请你|执行|读出|写着/u.test(text))return;
 // The subject of the question must name one function. A quoted purpose
 // or a deictic reference depends on more context than this route admits.
 const question=/(?:一般|通常)?会(?:怎样|怎么样|如何|发生什么|有什么(?:效果|作用|变化))$/u;
 if(!question.test(text))return;
 const subject=text.replace(question,'').replace(/(?:后|之后|的话)$/u,'');
 const action=/(?:点击|点按|按下|选择|选中|使用|单击)/gu;
 const [context='',name,...rest]=subject.split(action);
 // Do not treat arbitrary narrative ending in "说" or "问" as a salutation:
 // it could contain a name, negation, or a reference to an earlier turn.
 const lead=/^(?:请问|(?:我)?想知道|请?解释一下|有人[说问])?(?:如果|假如|假设|要是)?(?:我|我们)?$/u;
 if(!name||rest.length||!lead.test(context))return;
 const control=/^([\p{L}\p{M} -]{2,28}?)(?:按钮|选项卡|标签页|选项|菜单|开关)$/u.exec(name);
 if(!control)return;
 const label=canonical(control[1]!);
 const contextual=/[上下前后](?:方|面|侧|边|排|一|端|部|行|列)|上[、和]?下|顶端|底端|中部|居中|附近|相邻|左|右|这|那|某|哪|任意|当前|屏幕|全部|所有|相同|另|此|姓名|名字|的/u;
 if(label.length<2||refusal.test(label)||needsVisualContext(label)||contextual.test(label))return;
 const matches=controls.filter(c=>canonical(c.label).includes(label));
 if(matches.length>1||matches.length&&canonical(matches[0]!.label)!==label)return;
 return {question:'如果'+text.slice(context.length)+'？'};
}

// Only positive, independent requests for the same bounded set of
// reversible choices qualify. Never invent a second action from a noun.
export function spokenChoiceSequence(speech:string,controls:VoiceControl[]){
 if(speech.length>320||!/(?:然后|接着|再|最后)/u.test(speech)||!visualOperationRequested(speech)||
    dangerousVoiceControl.test(canonical(speech))||!hasVoiceChoices(controls))return;
 const clauses=speech.normalize('NFKC').trim().replace(/[。.!]+$/u,'').replace(/^(?:请)?(?:先|首先)/u,'')
  .split(/\s*[,。]?\s*(?:然后|接着|再|最后)\s*(?=(?:请)?(?:点击|选择|选中|切到|切换到|切换至|点按|单击))/u);
 const choices=controls.filter(c=>c.role==='AXRadioButton'&&c.value==='未选中').map(({id,label})=>({id,label}));
 if(clauses.length<2||clauses.length>=controlStepLimit||clauses.length>choices.length||
    new Set(clauses.map(canonical)).size!==clauses.length||
    choices.some(c=>c.label.length>64||/[\p{C}\p{Zl}\p{Zp}]/u.test(c.label)))return;
 const fixed:(number|undefined)[]=[];
 for(const question of clauses){
  if(!/(?:选项卡|标签页|标签|选项)$/u.test(question)||needsVisualContext(question))return;
  const focus=singleSelection(question,controls)?.focus;
  if(!focus||!('ids' in focus)||focus.ids.length!==choices.length||!choices.every((c,i)=>c.id===focus.ids[i]))return;
  fixed.push(literalVoiceChoice({question,controls:choices},controls));
 }
 const named=fixed.filter(id=>id!==undefined);
 if(new Set(named).size!==named.length)return;
 return {choices,clauses,fixed};
}

// Numbers are frame-local. Preserve the name, role, action and uniqueness
// across reflow, never the index or the previous frame's target number.
export function streamChoiceTarget(controls:VoiceControl[],label:string){
 const target=controls.find(c=>c.label===label);
 if(target&&controls.length<100&&new Set(controls.map(c=>c.id)).size===controls.length&&
    choice(target)&&safe(target,controls))return target;
}
