import {intentKeys} from './episode.js';
import {focusWords,hasRequestedDates,refersToCalendar,requestedDates} from './retrieval.js';

const vague=/^(?:怎样|有关|是否|还有|告诉|提到|何时|什么时候|如何|什么|哪些|哪个|哪几|需要|对此|目前|出来|问题|几个|变化|后来|之前|之后|进行|已经|可以|东西|时候|记录|上旬|中旬|下旬|月初|月底|月末)$/;
const conversation=/群里|群内|群聊|发言|消息|对话|聊天|原话|通知|讨论(?!会)|提出|提议|建议|反馈|求助|意见|谁说/;
const detailed=/纪要|内容|结论|决议|会上|会后|发言|行动项|共识|讨论|结果/;
const history=/演变|变化|过程|历次|每次|分别|各月|各个|时间线|哪些|前后|后来|最初|此前|历程|梳理|对比|回顾/;
const oldest=/最早|首次|最初|一开始|起初|第一[次场]/;
const latest=/最新|最后|近期|最近|目前|现在|当前/;
export const dateKey=(at:number)=>new Date(at+8*3600000).toISOString().slice(0,10);

// Qualifiers improve ranking only. In particular "月底" is not a precise
// interval for proving a total. Keep the conservative calendar count guard.
function period(text:string){
  const within=requestedDates(text);
  const hint=text.match(/月\s*(上旬|中旬|下旬|初|末|底)/)?.[1];
  const prefer=(at:number)=>{
    if(!within(at))return false;
    if(!hint)return true;
    const day=Number(dateKey(at).slice(8));
    return hint==='中旬'?day>=11&&day<=20:hint==='上旬'||hint==='初'?day<=10:day>=21;
  };
  return {within,prefer,dated:hasRequestedDates(text)};
}

function part(text:string,term:string){
  const words=focusWords(text,term).filter(w=>!vague.test(w.word));
  const keys=new Map(words.slice(0,96).map(w=>[w.key,w.weight]));
  for(const key of intentKeys(text))keys.set(key,3);
  const detail=detailed.test(text),chat=conversation.test(text);
  return {
    ...period(text),text,keys,detail,chat,calendar:refersToCalendar(text)&&!chat&&!detail,
    history:history.test(text),oldest:oldest.test(text),latest:latest.test(text),
  };
}

export function questionParts(question:string,term:string){
  const clausesToRank:string[]=[];
  for(const sentence of question.normalize('NFKC').split(/[?;!。\n]+/u)){
    if(!sentence.trim())continue;
    // Preserve dates and lists within a clause. A follow-up after a comma
    // gets its own slot when it introduces a new date or a new source.
    const clauses=sentence.split(/,(?!\s*\d{1,2}(?:,|月|日|号))/);
    let current='';
    for(const clause of clauses){
      if(!clause.trim())continue;
      if(current&&(hasRequestedDates(clause)||conversation.test(clause)!==conversation.test(current)||
          detailed.test(clause)!==detailed.test(current)||/[谁何哪几怎]|是否|什么|多少/.test(current))){
        clausesToRank.push(current);
        current='';
      }
      current+=(current?',':'')+clause;
    }
    if(current)clausesToRank.push(current);
  }
  // Bound the number of independent passes, keeping the tail of a long list.
  if(clausesToRank.length>12){
    const tail=clausesToRank.splice(11);
    clausesToRank.push(tail.join(' '));
  }
  return (clausesToRank.length?clausesToRank:[question]).map(text=>part(text,term));
}

export type QuestionPart=ReturnType<typeof part>;
