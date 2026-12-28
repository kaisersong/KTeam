// Source labels come only from headings in the owner's goal. An inline
// reference, a fenced example or an earlier model answer cannot add a source.
const normalize=(value:string)=>value.normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/gu,'').toUpperCase();
export function planSources(goal:string){
 const labels=new Set<string>();
 let fence='';
 for(const row of normalize(goal).split(/\r\n?|\n/u)){
  const line=row.trim();
  if(fence){if(line.startsWith(fence))fence='';continue;}
  const mark=line.match(/^(?:\x60{3,}|~{3,})/u);
  if(mark){fence=mark[0];continue;}
  const heading=line.replace(/^(?:#{1,6}\s+|[-*+]\s+)/u,'').replace(/\*\*/gu,'');
  const match=/^(?:资料|材料|段落|章节|SECTION\s+)?\s*(?:([A-Z])\s*(?:段|节|部分)?\s*(?:[、:)]|\.(?![A-Z0-9]))|\[([A-Z])\]|【([A-Z])】|\(([A-Z])\))\s*\S/u.exec(heading);
  if(match)labels.add((match[1]??match[2]??match[3]??match[4])!);
 }
 return [...labels];
}

// A label is one standalone letter. Preserve CLI, L2, IDs, API names and
// participant names. Lists must be checked in full, including range interiors.
const reference=/(?<![A-Z0-9_])[A-Z](?![A-Z0-9_]|-[A-Z]{2})(?:\s*(?:[/、,和与及至到~–—-]|\bAND\b|\bTO\b)\s*[A-Z](?![A-Z0-9_]))*/gu;
const before=/(?:资料|材料|原文|段落|文档|章节|附件|证据|评审|审阅|核对|依据|参照|参考|引用|根据|基于|对照|分析|复核|结合|检查|使用|见|第|以|用|按|据|SECTION|SOURCE|APPENDIX)\s*[:#]?\s*[\[【(「“]?\s*$/u;
const after=/^\s*(?:段|节|章|部分|所述|所列|中的?|里的?|给出|提到|指出|的|项资料|项材料)/u;

function singleReference(left:string,right:string){
 if(before.test(left)||(!left.endsWith('小')&&after.test(right)))return true;
 if(!left.trim()&&/^[.:、)]/u.test(right))return true;
 return /[\[【]\s*$/u.test(left)&&/^\s*[\]】]/u.test(right);
}

export function validPlanSources(labels:readonly string[],tasks:readonly string[]){
 if(!labels.length)return true;
 for(const task of tasks){
  const value=normalize(task).replace(/[*\x60]/gu,'');
  for(const found of value.matchAll(reference)){
   const [list]=found;
   if(list.length===1&&!singleReference(value.slice(0,found.index),value.slice(found.index!+1)))continue;
   let previous='';
   for(const item of list.replaceAll('AND','、').replaceAll('TO','至').matchAll(/[^A-Z]*[A-Z]/gu)){
    const letter=item[0].slice(-1);
    if(!labels.includes(letter))return false;
    if(previous&&/[至到~–—-]/u.test(item[0])){
     for(let i=previous.charCodeAt(0)+1;i<letter.charCodeAt(0);i++){
      if(!labels.includes(String.fromCharCode(i)))return false;
     }
     if(letter<previous)return false;
    }
    previous=letter;
   }
  }
 }
 return true;
}
