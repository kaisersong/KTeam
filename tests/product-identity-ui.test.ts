import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';
import {build} from 'esbuild';
import {createElement as h} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {productMark,providerMark} from '../desktop/renderer/src/product-identity.js';
import {initialBotLayout} from '../src/plugins/official/catalog.js';
import {withClickDom} from './helpers/react-act-dom.js';

const ui=(async()=>{
 const output=await build({
  stdin:{resolveDir:join(process.cwd(),'desktop/renderer/src'),contents:[
   "export {ProductLogo,ProductSelect} from './product-logo';",
   "export {BotMenuButtons} from './bot-plugin-controls';",
  ].join('\n')},
  bundle:true,platform:'browser',format:'esm',write:false,jsx:'automatic',
  plugins:[{name:'shared-react',setup(builder){
   builder.onResolve({filter:/^react($|\/)/},args=>({path:import.meta.resolve(args.path),external:true}));
  }}],
 });
 return import('data:text/javascript;base64,'+Buffer.from(output.outputFiles[0]!.contents).toString('base64'));
})();

test('小 K 的简报和本体星云只显示图标，保留名称、提示和独立的弹窗操作',async()=>{
 const {BotMenuButtons}=await ui;
 const opened:string[]=[];
 await withClickDom(async dom=>{
  await dom.mount(h(BotMenuButtons,{menus:initialBotLayout(true).entries,open:(key:string)=>opened.push(key)}));
  const html=dom.markup();
  assert.equal(html.match(/class="icon-button"/g)?.length,2);
  assert.equal(html.match(/aria-haspopup="dialog"/g)?.length,2);
  for(const label of ['简报','本体星云']){
   assert.ok(html.includes('title="'+label+'"'));
   assert.ok(html.includes('aria-label="'+label+'"'));
   assert.ok(!html.includes('>'+label+'<'));
   await dom.click(label);
  }
  assert.deepEqual(opened,['kteam.brief/today','kteam.nebula/explore']);
 });
});

test('模型型号优先于网关，自动生成的配置编号不冒充产品名称',()=>{
 const row={providerId:'kteam-private-id',providerLabel:'OpenRouter',model:'anthropic/claude-sonnet-4'};
 assert.equal(providerMark(row)?.brand,'openrouter');
 assert.equal(productMark(row)?.brand,'claude');
 assert.equal(productMark({...row,model:'custom'})?.brand,'openrouter');
 assert.equal(providerMark({providerId:'kteam-agent',providerLabel:'import-1',baseUrl:'https://open.bigmodel.cn/api'})?.brand,'zhipu');
 for(const [model,brand] of Object.entries({
  'glm-x-preview-1224':'zhipu','Qwen3.5-35B':'qwen','DeepSeek-V4':'deepseek','openai/gpt-5.2':'openai',
  'Flint INT4':'recursive','MLX':'apple','DGX':'nvidia',
  'K-IM V4':'kim','Kimi K2':'kimi','JEV':'jev','local-agent:xiaok-cli':'xiaok','local-agent:codex':'codex',
  '云之家':'yzj','企业微信':'wecom','飞书':'feishu','钉钉':'dingtalk','灵基':'lingee','千问办公':'qwen',
  Gmail:'gmail','QQ 邮箱':'qq','网易 163':'netease163',Outlook:'outlook',
 }))assert.equal(productMark(model)?.brand,brand,model);
});

test('标志仅从随包资源读取，端点和外部名称不能构造图片路径',async()=>{
 const root=join(process.cwd(),'desktop/renderer/public/products');
 for(const file of readdirSync(root)){
  if(file==='NOTICE.txt')continue;
  const id=file.split('.')[0]!;
  assert.equal(productMark(id)?.src,'./products/'+file,file);
  if(file.endsWith('.svg')){
   const content=readFileSync(join(root,file),'utf8');
   assert.doesNotMatch(content,/<(?:script|foreignObject|image)\b|\bon\w+\s*=|(?:href|url\()\s*=?\s*['"]?(?:https?:|data:|\/\/)/i,file);
  }
 }
 const {ProductLogo}=await ui;
 for(const product of ['custom-name','../../untrusted.svg','data:text/html,hi','https://example.invalid/glm','__proto__']){
  const html=renderToStaticMarkup(h(ProductLogo,{product}));
  assert.match(html,/product-generic/);
  assert.doesNotMatch(html,/<img\b|src=|href=|example\.invalid/);
 }
 for(const baseUrl of ['https://notopenai.com','https://openai.com.other.test','file://api.openai.com','bad URL']){
  assert.equal(providerMark({baseUrl}),undefined);
 }
});

test('模型下拉框保留原始值、禁用项和文字，Logo 不加入朗读名称',async()=>{
 const {ProductLogo,ProductSelect}=await ui;
 const html=renderToStaticMarkup(h(ProductSelect,{defaultValue:'chosen','aria-label':'选择模型'},
  h('option',{value:'chosen'},h(ProductLogo,{product:'glm-4.6'}),'GLM 4.6'),
  h('option',{value:'other',disabled:true},h(ProductLogo,{product:'Kimi'}),'Kimi')));
 assert.match(html,/<select[^>]*aria-label="选择模型"[^>]*>.*<selectedcontent>/);
 assert.match(html,/<option[^>]*value="chosen"[^>]*selected=""[^>]*><img[^>]*data-product="zhipu"[^>]*alt=""[^>]*aria-hidden="true"[^>]*>GLM 4\.6/);
 assert.match(html,/<option[^>]*value="other"[^>]*disabled=""[^>]*><img[^>]*data-product="kimi"[^>]*>Kimi/);
});
