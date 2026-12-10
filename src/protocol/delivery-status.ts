const statusLabel=/^(?:当前状态|交付状态)$/;
const evidenceLabel=/^(?:已核实|证据|核对结果)$/;
const separator=/^:?-{3,}:?$/;
const cells=(row:string)=>row.trim().slice(1,-1).split('|');
const tableRow=(row:string)=>/^\s*\|.*\|\s*$/.test(row);

function reconcileCell(status:string,evidence:string):string {
 const both=/安装(?:和|及|与)验收(?:均|都)未核实/.test(evidence);
 const installationUnknown=both||/(?:安装段|安装状态|安装结果|安装)\s*(?:记为|为|是|：|:)?\s*[「“"\x60*]*未核实/.test(evidence);
 const acceptanceUnknown=both||/(?:验收段|验收状态|验收结果|验收)\s*(?:记为|为|是|：|:)?\s*[「“"\x60*]*未核实/.test(evidence);
 // Revise the conclusion before any explanation or quote in the status cell.
 const end=status.search(/[（(]/);
 const conclusion=end<0?status:status.slice(0,end);
 return conclusion
  .replace(/(?<![仍从曾无非并])(?:尚)?未安装(?!过|的|包|原因|说明|凭证)/g,value=>installationUnknown?'安装未核实':value)
  .replace(/验收(?:尚)?未开始(?!的|原因)/g,value=>acceptanceUnknown?'验收未核实':value)
  +(end<0?'':status.slice(end));
}

/** Reconcile a table's status with explicit uncertainty stated in its evidence. */
export function reconcileDeliveryStatus(answer:string):string {
 const rows=answer.split('\n');
 for(let start=0;start<rows.length;start++){
  if(!tableRow(rows[start]!))continue;
  let end=start+1;
  while(end<rows.length&&tableRow(rows[end]!))end++;
  const table=rows.slice(start,end).map(cells);
  const labels=table[0]!.map(cell=>cell.trim());
  const statusColumn=labels.findIndex(label=>statusLabel.test(label));
  const evidenceColumn=labels.findIndex(label=>evidenceLabel.test(label));
  const rewrite=(index:number,column:number,evidence:string)=>{
   const row=table[index]!;
   const original=row[column]!;
   const next=reconcileCell(original,evidence);
   if(next===original)return;
   row[column]=next;
   rows[start+index]=rows[start+index]!.replace(/\|.*\|/,()=> '|'+row.join('|')+'|');
  };
  if(statusColumn>=0&&evidenceColumn>=0&&table[1]?.every(cell=>separator.test(cell.trim()))){
   for(let index=2;index<table.length;index++){
    const row=table[index]!;
    if(row.length===labels.length)rewrite(index,statusColumn,row[evidenceColumn]!);
   }
  }else{
   const statusIndex=table.findIndex(row=>row.length===2&&statusLabel.test(row[0]!.trim()));
   const evidence=table.filter(row=>row.length===2&&evidenceLabel.test(row[0]!.trim())).map(row=>row[1]).join('\n');
   if(statusIndex>=0)rewrite(statusIndex,1,evidence);
  }
  start=end-1;
 }
 return rows.join('\n');
}
