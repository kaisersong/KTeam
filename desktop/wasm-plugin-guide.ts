import {botMenuIcons} from '../src/protocol/bot-plugins.js';
import type {TeamManifest} from '../src/protocol/team-plugins.js';
import {teamPluginGuide} from './team-plugin-guide.js';

const example={
 manifestVersion:2,hostApi:1,id:'studio.quote',name:'报价测算',version:'1.0.0',
 description:'按单价和数量计算报价，结果可以带回聊天框。',
 provider:{kind:'wasm',abi:1},
 contributes:{
  menus:[{id:'quote',slot:'bot.header',title:'报价测算',icon:'chart',view:'quote',presentation:'panel'}],
  views:[{id:'quote',title:'报价测算',
   compute:{label:'计算报价',inputs:[
    {id:'price',label:'单价',kind:'number',min:0,required:true},
    {id:'units',label:'数量',kind:'number',min:1,integer:true,required:true},
   ],defaults:{price:4.25,units:7}},
   columns:[{id:'name',kind:'text',label:'项目'},{id:'amount',kind:'number',label:'金额'}],
   sections:[
    {kind:'metric',label:'预计金额',op:'sum',field:'amount',unit:' 元'},
    {kind:'table',label:'报价明细',fields:['name','amount']},
   ],
  }],
 },
} satisfies Omit<TeamManifest,'provider'>&{provider:{kind:'wasm';abi:1}};

const project={
 'package.blood':`Package {
    name: "estimate"
    caps: []
    ffi: Ffi { symbols: ["kteam_run_v1"] }
}`,
 'main.blood':`namespace estimate

@derive(Copy, std.Json)
priv struct Form { price: f64, units: u64 }

@derive(std.Json)
priv struct Input { abi: u64, view: str, values: Form }

@derive(std.Json)
priv struct Line { name: str, amount: f64 }

@derive(std.Json)
priv struct ResultPage { rows: Vec<Line> }

@export("kteam_run_v1")
pub fn kteam_run_v1(input: [u8], mut output: [u8]) -> u32 {
    let req = std.json.decode_bytes<Input>(input) ?? return 0
    if req.abi != 1 || req.view != "quote" || req.values.price < 0.0 { return 0 }
    let price = req.values.price * req.values.units.to_f64()
    let bill = ResultPage { rows: [Line { name: "合计", amount: price }] }
    let text = std.json.encode(bill)
    if text.len() > output.len() { return 0 }
    for i in 0..text.len() { output[i] = text.byte(i) }
    text.len().to_u32()
}`,
 'pack.mjs':`import {readFileSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

const manifest=JSON.parse(readFileSync('manifest.json','utf8'));
const wasm=readFileSync('plugin.wasm');
if(manifest.provider?.kind!=='wasm'||manifest.provider.abi!==1)throw Error('provider');
if(wasm.length>256*1024)throw Error('Wasm exceeds 256 KiB');
const mod=new WebAssembly.Module(wasm);
if(WebAssembly.Module.imports(mod).length)throw Error('Unexpected imports');
const exports=WebAssembly.Module.exports(mod);
for(const name of ['blood_alloc','kteam_run_v1','memory']){
  if(!exports.some(e=>e.name===name&&e.kind===(name==='memory'?'memory':'function')))throw Error(name);
}
manifest.provider.sha256=createHash('sha256').update(wasm).digest('hex');
manifest.provider.module=wasm.toString('base64');
const content=JSON.stringify(manifest);
if(Buffer.byteLength(content)>512*1024)throw Error('Package exceeds 512 KiB');
writeFileSync('plugin.kteam',content);
console.log('plugin.kteam',Buffer.byteLength(content),'bytes',manifest.provider.sha256);`,
 'manifest.json':JSON.stringify(example,null,2),
};

const fence='\x60\x60\x60';
export const bloodStarter=Object.entries(project).map(([name,content])=>
 name+'\n'+fence+name.split('.').pop()+'\n'+content+'\n'+fence).join('\n\n');

export const wasmPluginGuide={
 title:'Blood + Wasm',
 intro:'用 Blood 编写本机计算逻辑。Agent 编译后交付一个 .kteam 插件包，安装后直接从 Bot 顶栏打开，无需另起服务。',
 task:'请独立制作 KTeam 桌面端 Blood + Wasm 团队插件。先确认输入、结果和用户操作。交付可直接安装的单文件和可复现的源码。无需 KTeam 源码，不修改客户端。不要在未编译验证的情况下伪造模块或摘要。',
 steps:[
  ['构建和交付','将示例的四个文件放在同一目录。开发端使用 Blood 0.0.30、wasm-ld（可用 BLOOD_WASM_LD 指定路径）和 Node.js。依次执行下面三条命令，任一步失败就停止。只把 plugin.kteam 交给用户安装，用户无需编译器、Node.js 或 MCP 服务。\nblood --frozen check --offline\nblood --frozen build estimate --offline --release --emit cdylib --target wasm32-unknown-unknown -o plugin.wasm\nnode pack.mjs'],
  teamPluginGuide.steps[1],
  ['入口和页面','contributes 只含 menus 和 views，各 1–4 项。组内 id 唯一，符合 ^[a-z][a-z0-9_-]{0,39}$，避免对象原型保留字。菜单指定 id、slot 固定 bot.header、title、icon、view 指向页面 id、presentation 选 dialog 或 panel。所有页面都要有入口。图标可选 '+botMenuIcons.join('、')+'。'],
  ['本机计算','至少一个页面有 compute。label 为 1–24 字的按钮名，inputs 是 0–10 个表单字段，defaults 是可选的字段值对象。数字参数可设置 min、max 和 integer（布尔值，要求整数时边界也须为整数）。onOpen=true 时必须提供全部必填默认值，打开即算一次。只有 compute.inputs 会送入模块，其他表单用于汇总。计算页不声明 read、rows 或 allowImport，插件不声明 actions。'],
  ['单文件包','UTF-8 JSON 最多 512 KiB。provider.kind 固定 wasm，abi 为数字 1。打包脚本填入 module（标准 Base64，原始 Wasm 最多 256 KiB）和 sha256（原始字节的小写十六进制摘要）。可选 provider.data 按页面 id 存放随包数组，每页最多 1000 行，每行 1–16 个字段。分发时用 provider.notices 附上适用的许可证和版权文本，最多 16384 字符。请勿打包机密数据。'],
  ['Blood 接口','零导入，不使用 WASI、启动函数或外部权限。导出 memory、blood_alloc(i32,i32)→i32 和 kteam_run_v1(i32,i32,i32,i32)→i32。每次独立运行，线性内存上限 32 MiB，计算须在 4 秒内完成。输入是 UTF-8 JSON {abi:1,view:页面id,values:填写的参数,rows:该页随包数据或空数组}。只写入提供的输出缓冲区，返回实际字节数，失败返回 0。'],
  ['结果和列','输出 UTF-8 JSON 对象仅含 rows 和可选 message（1–800 字普通单行文本），最多 512 KiB。提供 columns（1–16 项，每项 id、label、kind，选 text、tag 或 number）时，rows 至多 1000 行，每行的键和类型必须与列完全相符。文字最多 2048 字，数字绝对值不超过一万亿。无列时返回空 rows 和非空 message。'],
  teamPluginGuide.steps[3],teamPluginGuide.steps[5],
  ['实际验收','先编译并验证示例 4.25 × 7 = 29.75。改写业务逻辑和页面，测试正常、异常、空数据和重算。安装时核对模块摘要，关联后从单聊顶栏打开，预览汇总由用户确认填入。升级保留插件和入口 id，提高三段版本号并重新打包。'],
 ],
 example,
} as const;
