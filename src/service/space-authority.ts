import {insideDirectory} from './directory-access.js';

export interface SpaceEffects {
 segments:readonly string[];
 reads:readonly {path:string}[];
 writes:readonly {path:string}[];
}
type Intent='bash'|'read'|'write';
type Check=(intent:Intent,request:Record<string,unknown>)=>Promise<'allow'|'deny'|'prompt'>;

// A compiler can describe effects but cannot grant them. Keep deny > ask > allow
// across all stages, including derived shell commands and implicit file inputs.
export async function authorizeEffects(plan:SpaceEffects,original:readonly string[],check:Check){
 let decision:'allow'|'prompt'='allow';
 for(const op of ['bash','read','write'] as const){
  const targets=op==='bash'?[...original,...plan.segments]:(op==='read'?plan.reads:plan.writes).map(file=>file.path);
  for(const target of new Set(targets)){
   const verdict=await check(op,op==='bash'?{command:target}:{file_path:target});
   if(verdict==='deny')return verdict;
   if(verdict==='prompt')decision='prompt';
  }
 }
 return decision;
}

export function boundToSpace(path:string,root:string,privateRoot?:string){
 return insideDirectory(root,path)&&(!privateRoot||!insideDirectory(privateRoot,path));
}
