import type {TeamManifest} from '../src/protocol/team-plugins.js';
import {botMenuIcons} from '../src/protocol/bot-plugins.js';

const example={
 manifestVersion:2,hostApi:1,id:'studio.estimate',name:'项目估算',version:'1.0.0',
 description:'填写人数和周期估算投入，也能导入分项明细核对工作量。',
 provider:{kind:'local'},
 contributes:{
  menus:[
   {id:'estimate',slot:'bot.header',title:'估算投入',icon:'chart',view:'estimate',presentation:'dialog'},
   {id:'costs',slot:'bot.header',title:'核对明细',icon:'list',view:'costs',presentation:'panel'},
  ],
  views:[
   {id:'estimate',title:'估算投入',sections:[
    {kind:'form',label:'预计投入',fields:[{id:'people',kind:'number',label:'参与人数',required:true},{id:'days',kind:'number',label:'计划天数',required:true}]},
    {kind:'calculation',label:'预计工作量',op:'multiply',left:'people',right:'days',unit:' 人天'},
    {kind:'checklist',label:'估算前提',items:['已核对投入比例','已计入评审与验收时间']},
   ]},
   {id:'costs',title:'核对明细',allowImport:true,
    columns:[{id:'step',label:'阶段',kind:'tag'},{id:'item',label:'事项',kind:'text'},{id:'days',label:'人天',kind:'number'}],
    rows:[{step:'开发',item:'页面实现',days:4},{step:'验收',item:'流程检查',days:2}],
    sections:[
     {kind:'metric',label:'合计人天',op:'sum',field:'days'},
     {kind:'chart',label:'分阶段投入',groupBy:'step',field:'days'},
     {kind:'table',label:'工作项',fields:['item','step','days'],filterBy:'step',sortBy:'days',descending:true},
    ]},
  ],
 },
} satisfies TeamManifest;

export const teamPluginGuide={
 title:'Bot 顶栏插件',
 intro:'直接交付一个 .json 文件，在 KTeam 桌面端安装、关联 Bot，就能打开团队自己的互动页面。',
 task:'请独立制作一个可直接安装的 KTeam 桌面端团队插件。无需 KTeam 源码、构建环境或客户端注册。先确认业务目标、入口、数据来源和用户要做的操作。优先交付能离线使用的页面。',
 steps:[
  ['交付文件','输出 UTF-8 JSON 对象，建议取名 team-name.kteam.json，最多 512 KB。无法附文件时只回复一个完整 JSON 对象。只用下述字段，不要脚本、HTML、URL、路径、凭据、真实私人数据或注释。交付前解析自检。'],
  ['插件标识','manifestVersion=2，hostApi=1。id 是团队和插件名以点分隔的小写标识，如 studio.estimate。每段以英文字母开头，只含小写字母、数字和连字符，总长不超过 76，保留 kteam.*。name、入口和页面 title 为 1–16 个字，限文字、数字、空格和 ·._-，避开系统按钮与官方名称。version 为无前导零的三段数字，每段 0–999999。可选 description 最多 300 字。'],
  ['入口与页面','provider 用 {"kind":"local"}。contributes 只含 menus 和 views，各 1–4 项。各处短 id 在本组内唯一，匹配 ^[a-z][a-z0-9_-]{0,39}$。每个菜单必须有 id、slot 固定 bot.header、title、icon、view 指向页面 id、presentation 选 dialog 弹窗或 panel 侧栏。所有页面都要有入口。图标可选 '+botMenuIcons.join('、')+'。'],
  ['交互组件','每页有 id、title 和按顺序排列的 sections 数组（1–16 项）。note 用 text（1–800 字）。其他组件用 label（1–48 字）。checklist 用 items（1–24 条短文字）。form 用 fields（1–10 项），每项含 id、label、kind，选 text、textarea、date、number、select，选填 required 布尔值，select 还须有 options（2–24 个不同短文本）。calculation 的 left 和 right 引用本页两个数字输入 id，op 选 add、subtract、multiply、divide，unit 可选。'],
  ['本地数据','数据页加 columns（1–16 项，每项有 id、label、kind，选 text、tag 或 number）。rows 为 JSON 对象数组，每行恰好包含所有列，最多 1000 行，文字最多 2048 字，数字绝对值不超过一万亿。可设 allowImport 为 true，用户在页面选择同结构的 JSON 数组临时替换数据。没有内置数据时请附一份可导入的示例文件。无数据页面省略 columns、rows、allowImport。'],
  ['统计和明细','metric 的 op 可选 count（无 field）、sum、average、min、max（须用 field 指向数字列），unit 可选。chart 用 groupBy 分组列，选填数字列 field 求和，省略则计数，点击柱条可筛选。table 每页最多一张，fields 为 1–8 个列 id，可加 filterBy、sortBy 和布尔值 descending。点行可看所有列。页面能预览汇总，由用户决定复制或填入聊天框。'],
  ['可选的团队服务','仅当有已配置的可信只读 HTTP MCP 服务才使用。provider 改成 {"kind":"mcp","contract":"studio.hours.v1"}，顶层 actions 写 [{"id":"load","operation":"hours_list","effect":"read","inputs":[]}]，操作名限小写字母开头加小写字母、数字和下划线。inputs 采用表单字段格式。查询页用 read 指向操作 id，保留 columns，去掉 rows 和 allowImport。用户选连接并确认时只发送输入参数。'],
  ['服务契约','团队自行部署无会话的 Streamable HTTP MCP，协议 2025-11-25，使用 JSON 响应，通知返回 202。只用 HTTPS 或本机回环 HTTP。tools/list 无分页，所选工具 _meta["kteam.app/page"] 等于 contract，annotations 含 readOnlyHint=true 和 destructiveHint=false。inputSchema 为闭合 object，additionalProperties=false，properties 和 required 对应 inputs，数字用 number，其余 string。tools/call 返回 structuredContent 仅含 rows 数组，各列与 columns 完全相符。不要创建、修改或自动启用用户连接。'],
  ['验收和更新','从「设置 → 工具管理 → 插件 → 安装插件」预览。确认安装后选择 Bot，关联入口并保存，在单聊顶栏或「更多插件」中验证，核对空数据、异常、筛选、草稿与解除关联。不要代用户发送。升级时沿用插件和入口 ID，提高版本号，重新安装文件。「已安装」里可回退上一个版本。'],
 ],
 example,
} as const;
