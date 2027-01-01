import assert from 'node:assert/strict';
import fs from 'node:fs';
import {resolve} from 'node:path';
import {test,type TestContext} from 'node:test';
import {connectCuaCatalog,macosCuaDriver,standardCuaArgs} from '../src/runtime/cua-catalog.js';
import {sharedRuntime} from '../src/runtime/native.js';

const command=resolve('test-driver','cua-driver');
const launch={type:'stdio',command,args:['mcp']};
const packed=['computer','browser','apps'];
const options={timeout:100};
function handshake(t:TestContext,results:(string[]|Error)[]){
 const log:string[]=[];
 const state={target:macosCuaDriver};
 const realpath=fs.realpathSync;
 t.mock.method(fs,'realpathSync',(path:string)=>path===command?state.target:realpath(path));
 const open=async(config:typeof launch)=>{
  log.push(config.args.join(' '));
  const result=results.shift();
  assert.ok(result);
  return {
   client:{async listTools(){
    log.push('list');
    if(result instanceof Error)throw result;
    return {tools:result!.map(name=>({name,inputSchema:{type:'object' as const}}))};
   }},
   async close(){log.push('close');},
  };
 };
 return {log,open,state};
}

test('原生驱动先关闭紧凑工具连接，再协商一次完整工具，不改保存的启动参数',async t=>{
 const {open,log}=handshake(t,[packed,['get_window_state']]);
 const result=await connectCuaCatalog(launch,open,options);
 assert.equal(result.catalog.tools[0]?.name,'get_window_state');
 assert.deepEqual(log,['mcp','list','close','mcp --legacy-mcp','list']);
 assert.deepEqual(launch.args,['mcp']);
 assert.ok(standardCuaArgs(result.launch.args));
 await result.connection.close();
 assert.equal(log.filter(entry=>entry==='close').length,2);
});

test('不重试自定义驱动、未知或重复工具、显式兼容模式和失败的握手',async t=>{
 const legacy={...launch,args:['mcp','--legacy-mcp']};
 const custom={...launch,args:['mcp','--custom']};
 assert.equal(standardCuaArgs(custom.args),false);
 const {open,log}=handshake(t,[packed,packed,packed,['apps,computer'],[...packed,'other'],[...packed,'apps'],new Error('disconnected')]);
 for(const config of [legacy,custom,{...launch,command:process.execPath},launch,launch,launch]){
  const result=await connectCuaCatalog(config,open,options);
  await result.connection.close();
 }
 await assert.rejects(connectCuaCatalog(launch,open,options),/disconnected/);
 assert.equal(log.filter(row=>row==='close').length,7);
 assert.equal(log.filter(row=>row==='mcp --legacy-mcp').length,1);
});

test('完整工具协商失败必须释放两个连接，取消和驱动路径变化不能重开',async t=>{
 const {open,log,state}=handshake(t,[['apps','computer'],new Error('unavailable'),packed,packed]);
 await assert.rejects(connectCuaCatalog(launch,open,options),/unavailable/);
 const controller=new AbortController();
 for(const change of [()=>controller.abort(),()=>{state.target='/changed';}]){
  const next=async(config:typeof launch)=>{
   const conn=await open(config);
   return {...conn,async close(){await conn.close();change();}};
  };
  const signal=controller.signal.aborted?undefined:controller.signal;
  await assert.rejects(connectCuaCatalog(launch,next,{...options,signal}),/abort|computer_driver_changed/i);
 }
 assert.equal(log.filter(row=>row==='close').length,4);
 assert.equal(log.filter(row=>row==='mcp --legacy-mcp').length,1);
});

// Independent subset of the native tool descriptions. Extra, unexposed
// options must not become part of the public computer-use surface.
function nativeTools(){
 const enums:Record<string,string[]>={
  button:['left','right','middle'],delivery_mode:['background','foreground'],
  scope:['window','desktop'],by:['line','page'],direction:['up','down','left','right'],
 };
 const type=(field:string)=>{
  if('pid window_id max_depth max_elements count duration_ms steps delay_ms amount'.split(' ').includes(field))return 'integer';
  if('x y from_x from_y to_x to_y'.split(' ').includes(field))return 'number';
  if(['modifier','modifiers'].includes(field))return 'array';
  if(['include_accessibility_tree','include_screenshot','on_screen_only'].includes(field))return 'boolean';
  return 'string';
 };
 function tool(name:string,fields:string,required:string[]=[]){
  const properties=Object.fromEntries(fields.split(' ').filter(Boolean).map(key=>[key,{type:type(key),enum:enums[key]}]));
  return {name,inputSchema:{type:'object' as const,properties,required}};
 }
 const target='pid window_id session element_token scope delivery_mode x y ';
 return [
  tool('list_apps',''),tool('list_windows','pid on_screen_only'),
  tool('get_window_state','pid window_id session query max_depth max_elements include_accessibility_tree include_screenshot screenshot_out_file',['pid','window_id']),
  tool('click',target+'button count debug_image_out modifier action'),
  tool('drag','pid window_id session scope delivery_mode modifier from_x from_y to_x to_y button duration_ms steps'),
  tool('scroll',target+'by direction amount',['direction']),
  tool('press_key',target+'key modifiers',['key']),
  tool('type_text',target+'text delay_ms',['text']),
  tool('set_value','pid window_id session element_token value',['value']),
 ];
}

test('合并点击接口仍要求完整的字段类型、枚举、必填集和唯一操作',async()=>{
 const {macosCuaCatalog,selectMacosCuaAbiProfile}=await sharedRuntime();
 const select=(tools:ReturnType<typeof nativeTools>)=>selectMacosCuaAbiProfile(macosCuaCatalog(tools));
 assert.equal(select(nativeTools()).id,'macos-0.91.1');
 for(const change of ['duplicate','mixed','count','button','window','drag','alias']){
  const tools=nativeTools(),click=tools.find(row=>row.name==='click')!;
  const properties=click.inputSchema.properties;
  if(change==='duplicate')tools.push(click);
  if(change==='mixed')properties.element_index={type:'integer',enum:undefined};
  if(change==='count')properties.count!.type='string';
  if(change==='button')properties.button!.enum=['left'];
  if(change==='window')tools.find(t=>t.name==='get_window_state')!.inputSchema.required.pop();
  if(change==='drag')delete tools.find(t=>t.name==='drag')!.inputSchema.properties.to_y;
  if(change==='alias')tools.push({...click,name:'double_click'});
  assert.throws(()=>select(tools),/ABI/);
 }
});

test('原有两种令牌接口仍调用独立的双击与右键操作',async()=>{
 const {macosCuaCatalog,createMacosCuaConnection,selectMacosCuaAbiProfile}=await sharedRuntime();
 for(const pidRequired of [true,false]){
  const tools=nativeTools();
  const row=(name:string)=>tools.find(t=>t.name===name)!.inputSchema;
  const tree=row('get_window_state').properties;
  delete tree.include_accessibility_tree;
  tree.capture_mode={type:'string',enum:['ax','vision']};
  row('drag').required=['from_x','from_y','to_x','to_y'];
  for(const name of ['click','drag'])row(name).properties.from_zoom={type:'boolean',enum:undefined};
  if(pidRequired)row('set_value').required.push('pid');
  for(const name of ['double_click','right_click']){
   tools.push({name,inputSchema:{...row('click'),required:pidRequired?['pid']:[]}});
  }
  const catalog=macosCuaCatalog(tools);
  assert.equal(selectMacosCuaAbiProfile(catalog).id,pidRequired?'macos-0.33.1':'macos-0.41.2');
  const calls:string[]=[];
  const connection=createMacosCuaConnection(catalog,{
   dispose(){},
   async callToolResult(name:string){calls.push(name);return {isError:false,images:[],summary:'',text:''};},
  });
  for(const name of ['double_click','right_click'])await connection.callToolResult(name,{pid:5,window_id:7,x:2,y:4});
  assert.deepEqual(calls,['double_click','right_click']);
 }
});

test('双击、右键、窗口树和像素坐标仅映射一次，错误参数与失效操作不触发额外输入',async()=>{
 const {macosCuaCatalog,createMacosCuaConnection}=await sharedRuntime();
 const calls:unknown[]=[];
 const adapter=createMacosCuaConnection(macosCuaCatalog(nativeTools()),{
  dispose(){},
  async callToolResult(name:string,input:Record<string,unknown>){
   calls.push({name,input});
   if(input.pid===99)throw Error('unknown result');
   return {isError:false,images:[],summary:'',text:''};
  },
 });
 const target={pid:12,window_id:5};
 const token={...target,element_token:'s00000001:9'};
 await adapter.callToolResult('double_click',{...target,snapshot_id:'s00000001',element_index:9,button:'right',count:3});
 await adapter.callToolResult('right_click',{...token,button:'left',count:2,action:'delete'});
 await adapter.callToolResult('click',{...target,x:25,y:33,from_zoom:false});
 for(const capture_mode of ['ax','vision'])await adapter.callToolResult('get_window_state',{...target,capture_mode});
 assert.deepEqual(calls,[
  {name:'click',input:{...token,count:2}},
  {name:'click',input:{...token,button:'right'}},
  {name:'click',input:{...target,x:25,y:33}},
  ...[true,false].map(include_accessibility_tree=>({name:'get_window_state',input:{...target,include_screenshot:true,include_accessibility_tree}})),
 ]);
 const invalid:[string,Record<string,unknown>][]=[
  ['drag',{...target,from_x:1,from_y:2}],['right_click',{...token,pid:undefined}],
  ['click',{...target,x:8,y:9,from_zoom:true}],['double_click',{...target,x:8}],
  ['click',{...token,x:1,y:1}],['double_click',{...target,element_token:'unknown'}],
  ['get_window_state',{...target,capture_mode:'unknown'}],['set_value',{value:'text'}],
 ];
 for(const [name,input] of invalid)await assert.rejects(adapter.callToolResult(name,input));
 assert.equal(calls.length,5);
 await assert.rejects(adapter.callToolResult('double_click',{...token,pid:99}),/unknown result/);
 assert.equal(calls.length,6);
});
