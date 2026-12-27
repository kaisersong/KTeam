import {KTeamError} from '../errors.js';

// Only bracketed evidence labels are citations. Keep literal code, escaped
// examples, URLs and Markdown links out of the replacement pass.
const literal = /\\.|(`+)[^`]*\1|\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s，。！？；、]+/;
const link = /!?\[[^[\]]*\]\([^)]*\)|\[(?!\s*[eghk]\d)[^[\]]*\]\[[^[\]]*\]|\[[^[\]]*\]\[(?!\s*[eghk]\d)[^[\]]*\]/;
// Match the innermost label, even when a sentence in parentheses contains it.
const bracket = /[\[【［(（][^[\]【】［］()（）]+[\]】］)）]/;
const wrappers=['[]','【】','［］','()','（）'];
const range = /\s*[-~～至到–—]\s*(?=[\[【［（(]\s*[EGHK]\d)/;
const inline = new RegExp([literal.source,link.source,
  '('+bracket.source+')(?:('+range.source+')('+bracket.source+'))?',
  /(?<![A-Za-z0-9_])E[1-9]\d*(?![A-Za-z0-9_])/.source,
].join('|'),'gi');
const original = /^[GHK](?:0|[1-9]\d*)$/;
const reference = /^[EGHK]\d+$/;
const example = /(?:示例|举例|例如|格式|例子|example|e\.g\.)\s*[:：]?\s*$/i;

function labels(value:string) {
  if (!wrappers.includes(value.at(0)!+value.at(-1)!)) return '';
  return value.slice(1,-1).replace(/[Ａ-Ｚａ-ｚ０-９]/g,c=>c.normalize('NFKC')).trim()
    .replace(/^(?:来源|证据|引用|编号)\s*[:：]?\s*/,'').toUpperCase();
}

// Snapshot the authorized order for one request. Neither the kind nor the
// original number can be inferred from an E label.
export function evidenceCitations(refs:readonly string[],literals?:string) {
  const keys=new Map<string,string>();
  const sources=new Map<string,string>();
  for (const ref of refs) {
    if (typeof ref!=='string' || !original.test(ref) || keys.has(ref))
      throw new KTeamError('ontology_invalid_input');
    const key='E'+(keys.size+1);
    keys.set(ref,key);
    sources.set(key,ref);
    sources.set(ref,ref);
  }
  function key(ref:string) {
    const value=keys.get(ref);
    if (!value) throw new KTeamError('ontology_source_changed',409);
    return value;
  }

  function decode(answer:string) {
    const invalid=new Set<string>();
    function unknown(label:string) {
      invalid.add(label);
      return '〔引用未核对 '+label+'〕';
    }
    function resolve(label:string) {
      const ref=sources.get(label);
      return ref?'['+ref+']':unknown(label);
    }
    // Ranges are defined only over the dense ordinals in this request.
    // Never interpolate persistent IDs or bridge different source kinds.
    let remaining=128;
    function interval(text:string) {
      const span=/^E([1-9]\d*)\s*[-~～至到–—]\s*E([1-9]\d*)$/.exec(text);
      if (!span) return;
      const start=Number(span[1]),stop=Number(span[2]),size=stop-start+1;
      if (stop>keys.size || size<2 || size>remaining) return;
      const labels=Array.from({length:size},(_,i)=>'E'+(start+i));
      const kind=sources.get(labels[0]!)?.[0];
      if (!kind || !labels.every(label=>sources.get(label)?.[0]===kind)) return;
      remaining-=size;
      return labels.map(resolve).join(' ');
    }
    let fence:string|undefined;
    const result=answer.split('\n').map(line=>{
      const marker=/^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (fence) {
        if (marker?.startsWith(fence) && line.trim()===marker) fence=undefined;
        return line;
      }
      if (marker) { fence=marker; return line; }
      if (/^(?: {4}|\t| {0,3}\[[^\]]+\]:\s*(?:https?:|<|\/|#))/.test(line)) return line;
      return line.replace(inline,(match,_code,group:string|undefined,separator:string,end:string|undefined,offset:number)=>{
        if (example.test(line.slice(Math.max(0,offset-20),offset))) return match;
        // Prose can repeat an already cited alias. Preserve identifiers from
        // the question or sources and never turn bare text into a citation.
        if (!group) {
          if (literals!==undefined && /^E[1-9]\d*$/.test(match) && !literals.includes(match)
            && answer.includes('['+match+']')) return sources.get(match)??match;
          return match;
        }
        const text=labels(group)+(end?separator+labels(end):'');
        if (!/^[EGHK]\d/.test(text)) return match;
        const parts=text.split(/[\s,，、;；/／|和及]+/);
        if (parts.every(part=>reference.test(part))) return parts.map(resolve).join(' ');
        const expanded=interval(text);
        if (expanded) return expanded;
        if (/^[EGHK\d\s,，、;；/／|和及…~～至到.\-–—]+$/.test(text)) return unknown(text);
        return match;
      });
    }).join('\n');
    return {answer:result,invalidRefs:[...invalid]};
  }
  return {key,decode};
}
