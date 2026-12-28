export const modelToolOutputNotice='工具请求格式错误，尚未执行。';

function jsonObject(value:unknown):value is Record<string,unknown>{
 return value!==null&&typeof value==='object'&&!Array.isArray(value);
}

function wholeJsonToolOutput(text:string):boolean {
 let content=text.trim();
 if(content.startsWith('```')&&content.endsWith('```')){
  content=content.slice(3,-3).replace(/^json/i,'').trim();
 }
 if(!content.startsWith('{')||!content.endsWith('}'))return false;
 try{
  const value:unknown=JSON.parse(content);
  if(!jsonObject(value)||Object.keys(value).length!==2||!Object.hasOwn(value,'arguments'))return false;
  const name=Object.hasOwn(value,'function')?value.function:Object.hasOwn(value,'name')?value.name:undefined;
  if(typeof name!=='string'||!/^[a-z][a-z0-9_.:-]{0,127}$/i.test(name))return false;
  const args=value.arguments;
  return jsonObject(typeof args==='string'?JSON.parse(args):args);
 }catch{
  return false;
 }
}

export function unexecutedModelToolOutput(text:string,options?:{toolsEnabled?:boolean}):boolean {
 return /<(?:(?:｜｜|\|\|)DSML(?:｜｜|\|\|)\s+(?:calls|invoke|parameter)|\/?tool_call(?:s)?\b)/iu.test(text)||
  /<(?:[a-z][a-z0-9]*(?:_[a-z0-9]+)+|bash|read|write|edit|grep|glob)>\s*\{/iu.test(text)||
  (options?.toolsEnabled!==false&&wholeJsonToolOutput(text));
}
