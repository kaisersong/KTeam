import {check,type Slot} from "./contract.js";

// Work only from the authenticated goal. A model answer, a filename and an
// attachment preview can never set another source's requirements.
export type Assignment={
  source:Slot;brief?:string;periods?:number;requiredPeak?:number;trend?:"increasing"|"decreasing";
};
const numerals=["零","一","二","三","四","五","六","七","八","九","十","十一","十二"];
const numberOf=(v:string)=>v==="两"?2:/^\d+$/.test(v)?Number(v):numerals.indexOf(v);
const count=/(?:^|共|生成|设计|绘制|提供|构造|各自|各|连续|包含|模拟)\s*([0-9]{1,2}|[一二两三四五六七八九十]{1,2})\s*期/gu;
const peak=/第\s*([0-9]{1,2}|[一二两三四五六七八九十]{1,2})\s*期\s*(?:为|是|达到|出现|设置为|设为)?\s*(?:唯一的?)?\s*(?:最高(?:值|点)?|尖峰|峰值)(?![值点]?(?:之一|或|与|和))/gu;
const where=/(?:唯一的?)?(?:最高(?:值|点)?|尖峰|峰值)(?:期)?\s*(?:出现在|安排在|设在|位于|在|是|为)\s*第\s*([0-9]{1,2}|[一二两三四五六七八九十]{1,2})\s*期/gu;
function single(items:number[]){
  const values=new Set(items.filter(n=>n>=0));
  check(values.size<=1,"series_role_conflict");
  return [...values][0];
}
function numbers(text:string,pattern:RegExp){
  return Array.from(text.matchAll(pattern),m=>numberOf(m[1]!));
}

// Recognize explicit source labels such as "(A)", "A:" and "协作者 B".
// Only scope the labelled clause. Keep shared instructions and never infer
// roles from a machine name, contact address or order of appearance.
export function assignmentFor(goal:string,source:Slot){
  const lines=goal.normalize("NFKC").split(/[。;!?\r\n]+|,(?=\s*(?:[\p{L}\p{N}_.-]{0,32}\s*\([kab]\)|[kab]\s*:|协作者\s*[ab]\b|小k))/iu);
  const own:string[]=[],shared:string[]=[];
  let labelled=false;
  for(const raw of lines){
    const line=raw.trim();
    if(!line)continue;
    const m=/^(?:[\p{L}\p{N}_.-]{0,32}\s*\(\s*([kab])\s*\)|([kab])\s*:|协作者\s*([ab])\b|小(k)\b)\s*:?\s*/iu.exec(line);
    if(!m){shared.push(line);continue}
    labelled=true;
    if(m.slice(1).find(Boolean)?.toLowerCase()===source)own.push(line.slice(m[0].length));
  }
  const common=shared.join("。"),brief=own.join("。");
  const assignment:Assignment={source};
  if(brief){
    assignment.brief=brief;
    const periods=single(numbers(brief,count))??single(numbers(common,count));
    // Only a positive, unambiguous declaration can override the draft.
    const clauses=brief.split(/[。,]/).filter(c=>!/(?:不|无|非|勿|禁止|避免|可选|例如|假设|或者|并列|[或与和]第)/u.test(c));
    const requiredPeak=single(clauses.flatMap(c=>[...numbers(c,peak),...numbers(c,where)]));
    const up=clauses.some(c=>/逐期(?:缓慢|平稳|持续|严格)?(?:增长|上升|增加|递增)/u.test(c));
    const down=clauses.some(c=>/逐期(?:缓慢|平稳|持续|严格)?(?:下降|降低|减少|递减)/u.test(c));
    check(!(up&&down)&&(periods===undefined||periods>=2&&periods<=12)&&
      (requiredPeak===undefined||requiredPeak>=1&&requiredPeak<=(periods??12)&&
        (!up||!periods||requiredPeak===periods)&&(!down||requiredPeak===1)),"series_role_conflict");
    if(periods)assignment.periods=periods;
    if(requiredPeak)assignment.requiredPeak=requiredPeak;
    if(up||down)assignment.trend=up?"increasing":"decreasing";
  }
  return {assignment,goal:labelled?common:goal};
}

export function matchesTrend(a:Assignment,values:number[]){
  return !a.trend||values.every((v,i)=>i===0||(a.trend==="increasing"?v>values[i-1]!:v<values[i-1]!));
}

// Shared by the sender, the recipients and the coordinator. The result is
// limited to objectively testable constraints, never a claim of full compliance.
export function sampleFindings(a:Assignment,values:number[]){
  const issues:string[]=[];
  if(a.periods&&a.periods!==values.length)issues.push("要求 "+a.periods+" 期，实收 "+values.length+" 期");
  if(a.requiredPeak){
    const max=Math.max(...values);
    const at=values.flatMap((v,i)=>v===max?[i+1]:[]);
    if(at.length!==1||at[0]!==a.requiredPeak)
      issues.push("要求第 "+a.requiredPeak+" 期唯一最高，实际最高在第 "+at.join("、")+" 期");
  }
  if(!matchesTrend(a,values))issues.push(a.trend==="increasing"?"未按要求逐期增长":"未按要求逐期下降");
  return issues;
}
