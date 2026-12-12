import {posix} from 'node:path';

// Recognize a single literal input. This describes the request, not authority to
// run Python or the original shell. Execution also requires a native sandbox.
export function pythonJsonQuery(command:string,cwd:string){
 if(!cwd.startsWith('/')||command.length>16384||/[\r\0`$\\]/.test(command))return;
 const lines=command.trim().split('\n');
 const header=/^(?:\/usr\/bin\/)?python3?[ \t]+-[ \t]+<<[ \t]*(['"])([a-zA-Z_]\w*)\1[ \t]*$/.exec(lines.shift()!);
 if(!header||lines.pop()!==header[2]||lines.includes(header[2]!))return;
 const program=lines.join('\n');
 const body=lines.map(line=>line.trim()).filter(Boolean);
 if(!/^import\s+json$/.test(body.shift()??''))return;
 const binding=/^([A-Za-z_]\w*)\s*=\s*(['"])([^'"]+)\2$/.exec(body[0]??'');
 if(binding)body.shift();
 const load=/^(?:[A-Za-z_]\w*\s*=\s*)?json\.load\(\s*open\(\s*(?:([A-Za-z_]\w*)|(['"])([^'"]+)\2)(?:\s*,\s*['"]rt?['"])?(?:\s*,\s*encoding\s*=\s*['"]utf-?8['"])?\s*\)\s*\)$/i.exec(body.shift()??'');
 if(!load||load[1]!==binding?.[1])return;
 const file=binding?.[3]??load[3];
 if(!file||!file.endsWith('.json')||file.split('/').includes('..')||/[\x00-\x1f]/.test(file))return;
 const rest=body.join('\n').replace(/"[^"\n]*"|'[^'\n]*'/g,'0');
 if(!/\bprint\s*\(/.test(rest)||/['"@;#]|__|\b(?:import|from|open|exec|eval|while|class|def|lambda|global|del|with|raise|try)\b/.test(rest))return;
 for(const call of rest.matchAll(/([\w.]+)\s*\(/g)){
  if(!/^(?:print|len|str|int|list|dict|type|isinstance|enumerate|sorted|json\.dumps|[A-Za-z_]\w*\.(?:get|keys|values|items))$/.test(call[1]!))return;
 }
 return {path:posix.resolve(cwd,file),program};
}
