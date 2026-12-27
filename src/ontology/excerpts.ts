// Two host-verified windows of the same record. A clipping marker isn't
// content, but never match through an interior omission or a redaction.
function body(text:string) {
  return text.trim().replace(/^…|…$/gu,'').trim();
}

// Where two windows overlap, retain the entire boundary sentence. Remove
// repeated complete sentences only if the shared text has a unique position.
function continuation(left:string,right:string) {
  const a=body(left),b=body(right);
  if (!left.endsWith('…') && !right.startsWith('…')) return;
  if (/[…\uFFFD]|\.{3,}|\*{2,}/.test(a+b)) return;
  for (let n=Math.min(a.length,b.length);n>=16;n--) {
    const span=b.slice(0,n);
    if (!a.endsWith(span)) continue;
    if (a.indexOf(span)!==a.length-n || b.indexOf(span,1)>=0) return;
    const cut=Math.max(span.lastIndexOf('。'),span.lastIndexOf('\n'),span.lastIndexOf('；'))+1;
    if (cut>=12 && b.slice(cut).trim()) return [left,'…'+b.slice(cut).trimStart()+(right.endsWith('…')?'…':'')];
    return;
  }
}

function covers(content:string,excerpt:string) {
  // A generated heading may be separated by a space instead of a newline.
  // Preserve word boundaries, empty paragraphs and the original quotation.
  const comparable=(s:string)=>s.replace(/[ \t]*\r?\n[ \t]*/g,' ').replace(/[\t\p{Zs}]+/gu,' ').replace(/([!?。;]) +(?=\p{Script=Han})/gu,'$1');
  if (/\r?\n[ \t]*\r?\n/.test(content) || /\r?\n[ \t]*\r?\n/.test(excerpt)) return content.includes(excerpt);
  return !!excerpt && comparable(content).includes(comparable(excerpt));
}

// The extractor carries the governing heading into a later item. An exact
// match for both parts in the same section already supplies that evidence.
function section(primary:string,extra:string) {
  const header=extra.match(/^([^。;!?\n:]{2,48}:|【[^】\n]{1,36}】|《[^》\n]{1,36}》) +(.+)$/u);
  if (!header) return;
  const title=header[1]!,detail=header[2]!;
  if (detail.length<6 || /…|\.{3,}|\*{2,}/.test(extra)) return;
  const at=primary.indexOf(detail);
  if (at<0 || at!==primary.lastIndexOf(detail)) return;
  const prior=primary.slice(0,at);
  const start=prior.indexOf(title);
  if (start<0) {
    if (primary.startsWith('…') && /^\d{1,2}[.、)]/.test(detail)) return [title+' …',primary];
    return;
  }
  if (start!==prior.lastIndexOf(title) || (start && !/[。;\n]\s*$/.test(prior.slice(0,start)))) return;
  const between=prior.slice(start+title.length);
  if (/[:：…【《]|\n\s*\n|\.{3,}|\*{2,}/.test(between)) return;
  if (!/[。;\n]\s*$/.test(between)) return;
  return [primary];
}

export function combine(primary:string,extra:string) {
  const a=body(primary),b=body(extra);
  if (primary.includes(extra) || covers(a,b)) return [primary];
  if (extra.includes(primary) || covers(b,a)) return [extra];
  // Never invent a continuous quotation from two non-contiguous windows.
  return section(primary,extra) ?? continuation(primary,extra) ?? continuation(extra,primary) ?? [primary,extra];
}
