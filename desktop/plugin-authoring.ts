import type {PluginManifest} from '../src/protocol/plugins.js';
import {teamPluginGuide} from './team-plugin-guide.js';
import {bloodStarter,wasmPluginGuide} from './wasm-plugin-guide.js';

export const meetingExample={
 manifestVersion:1,id:'meeting-notes',name:'会议助手',version:'1.0.0',
 description:'把会议记录整理成可以跟进的事项。',
 contributes:{commands:[{id:'summary',title:'整理会议纪要',
  draft:'请根据我提供的会议记录，分开列出已确认的决定和待讨论的问题。每项行动写明负责人和截止日期，记录里没有的标为待确认。'}]},
} satisfies PluginManifest;

export const authoringGuides={
 shortcut:{
  title:'聊天快捷指令',
  intro:'生成一个 .json 文件。在聊天中选择指令后，文字会填入输入框，发送前可以编辑。',
  task:'请为 KTeam 桌面端制作一个聊天快捷指令插件。若我没说具体需求，先问我希望在聊天框里填入什么文字。',
  steps:[
   ['交付文件','输出一个 UTF-8 编码的 .json 文件，最多 512 KB。无法生成附件时，只返回完整的 JSON 对象。不要加注释或额外字段。'],
   ['插件信息','manifestVersion 固定为数字 1。填写 id、name（1–80 字符）和 version（三段数字，每段 0–999999，无前导零）。description 可省略，填写时为 1–300 字符。升级时沿用插件 id 并提高版本号。'],
   ['指令列表','contributes 只含 commands 数组，共 1–16 项。每项只含 id、title（1–100 字符）和 draft（1–4096 字符）。两种 id 都须匹配 ^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$，最长 64 字符。包内指令 id 唯一。'],
   ['文字内容','draft 是会填到输入框的普通文本，去除首尾空白后不能为空或以 / 开头。只允许换行、回车、制表这些控制符。不要放入密钥、脚本或真实个人数据。不会自动替换变量、读取会话或发送。'],
   ['自检','先解析 JSON 并逐项核对字段。用户在「设置 → 工具管理 → 插件 → 添加指令」预览，确认后再启用。聊天中输入 /plugin 并选中指令，确认填入的文字与 draft 一致。不要代用户发送。'],
  ],
  example:meetingExample,
 },
 header:teamPluginGuide,
 wasm:wasmPluginGuide,
} as const;
export type GuideTopic=keyof typeof authoringGuides;

// Only explicitly entered requirements and the bundled reference go into a user-initiated copy.
export function instructionsForAgent(topic:GuideTopic,requirement=''){
 const guide=authoringGuides[topic];
 return [guide.task,requirement.trim()&&'我的需求\n'+requirement.trim(),guide.intro,
  ...guide.steps.map(([title,content],i)=>(i+1)+'. '+title+'\n'+content),
  topic==='wasm'?'可编译示例\n\n'+bloodStarter:'清单示例\n'+JSON.stringify(guide.example,null,2)].filter(Boolean).join('\n\n');
}
