import {KTeamError} from '../errors.js';

export const MAX_PERSONAL_WORDS=100;
export const MAX_PERSONAL_WORD_LENGTH=48;
const MAX_LOCAL_WHISPER_PROMPT_CHARS=400;

function normalizeWord(raw:string){
 return raw.normalize('NFKC').trim().replace(/\s+/gu,' ');
}

function escapeRegExp(value:string){
 return value.replace(/[.*+?^${}()|[\]\\]/gu,'\\$&');
}

function dedupeWords(items:readonly string[],strict:boolean){
 const seen=new Set<string>();
 const out:string[]=[];
 for(const raw of items){
  if(typeof raw!=='string'){
   if(strict)throw new KTeamError('voice_personal_words_invalid');
   continue;
  }
  if(/[\u0000-\u001F\u007F]/u.test(raw)){
   if(strict)throw new KTeamError('voice_personal_words_invalid');
   continue;
  }
  const word=normalizeWord(raw);
  if(!word)continue;
  if(word.length>MAX_PERSONAL_WORD_LENGTH){
   if(strict)throw new KTeamError('voice_personal_words_invalid');
   continue;
  }
  const key=word.toLowerCase();
  if(seen.has(key))continue;
  seen.add(key);
  out.push(word);
  if(out.length>MAX_PERSONAL_WORDS){
   if(strict)throw new KTeamError('voice_personal_words_limit');
  }
 }
 return out;
}

/** Validate and normalize personal hotwords saved in local voice settings. */
export function parsePersonalWords(input:unknown):string[]{
 if(!Array.isArray(input))throw new KTeamError('voice_personal_words_invalid');
 return dedupeWords(input,true);
}

/** Parse multiline/comma-separated text from settings UI without throwing on >100 so UI can show count. */
export function parsePersonalWordsText(text:string):string[]{
 if(!text.trim())return [];
 return dedupeWords(text.split(/[\r\n,，;；]+/u),false);
}

/** Only allow sending hotword prompts to a local loopback ASR service. */
export function isLoopbackAsrUrl(rawUrl:string):boolean{
 try{
  const parsed=new URL(rawUrl);
  return ['http:','https:'].includes(parsed.protocol)&&
   !parsed.username&&!parsed.password&&
   ['127.0.0.1','[::1]','localhost'].includes(parsed.hostname);
 }catch{
  return false;
 }
}

/** Build a bounded vocabulary hint for local loopback Whisper endpoints. */
export function buildLocalWhisperPrompt(words:readonly string[]):string{
 const out:string[]=[];
 let total=0;
 for(const raw of words){
  const word=normalizeWord(raw);
  if(!word)continue;
  const added=out.length?word.length+2:word.length;
  if(total+added>MAX_LOCAL_WHISPER_PROMPT_CHARS)break;
  out.push(word);
  total+=added;
 }
 return out.join(', ');
}

function buildCorrectionPattern(word:string):RegExp|undefined{
 // Build case-insensitive pattern for ASCII/mixed terms, including common
 // ASR split-space variants like "k team" -> "KTeam" or "xiao k" -> "xiaok".
 const compact=word.replace(/\s+/gu,'');
 if(!compact||!/[A-Za-z0-9]/u.test(compact))return;
 const variants=new Set<string>();
 variants.add(escapeRegExp(word).replace(/\s+/gu,'\\s+'));
 if(/^[A-Za-z0-9]+$/u.test(compact)&&compact.length>=3){
  // CamelCase or prefix+letter splits: KTeam -> K\s*Team, xiaok -> xiao\s*k
  const camel=compact.replace(/([a-z0-9])([A-Z])/gu,'$1\\s*$2').replace(/([A-Z]+)([A-Z][a-z])/gu,'$1\\s*$2');
  if(camel!==compact)variants.add(camel);
  if(/^[A-Za-z]+[0-9]+$/u.test(compact)||/^[a-z]{3,}[a-z]$/u.test(compact)){
   // Allow single optional space before trailing letter/digits (e.g. "xiao k" -> "xiaok")
   const splitLast=compact.slice(0,-1)+'\\s*'+compact.slice(-1);
   variants.add(splitLast);
  }
  const splitFirst=compact.slice(0,1)+'\\s*'+compact.slice(1);
  if(compact.length>=4)variants.add(splitFirst);
 }else if(/[\p{Script=Han}]/u.test(compact)&&/[A-Za-z0-9]/u.test(compact)){
  // Mixed CJK + Latin: allow optional space between script boundaries (e.g. "小 k" -> "小K")
  const mixed=escapeRegExp(compact)
   .replace(/([\p{Script=Han}])([A-Za-z0-9])/gu,'$1\\s*$2')
   .replace(/([A-Za-z0-9])([\p{Script=Han}])/gu,'$1\\s*$2');
  variants.add(mixed);
 }
 const body=[...variants].join('|');
 const startsLatin=/^[A-Za-z0-9]/u.test(word);
 const endsLatin=/[A-Za-z0-9]$/u.test(word);
 return new RegExp(
  `${startsLatin?'(?<![A-Za-z0-9_])':''}(?:${body})${endsLatin?'(?![A-Za-z0-9_])':''}`,
  'giu'
 );
}

/** Apply local deterministic hotword casing & spacing corrections to a transcript. */
export function applyPersonalWords(text:string,words:readonly string[]|undefined):string{
 if(!text||!words?.length)return text;
 const normalized=dedupeWords(words,false)
  .slice(0,MAX_PERSONAL_WORDS)
  .sort((a,b)=>b.length-a.length);
 let out=text;
 for(const word of normalized){
  const pattern=buildCorrectionPattern(word);
  if(!pattern)continue;
  out=out.replace(pattern,word);
 }
 return out;
}
