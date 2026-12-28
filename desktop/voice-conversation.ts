import {createHash} from 'node:crypto';
import {guidanceBox} from './voice-controls.js';
import {sensitiveEntry} from '../src/service/spoken-entry.js';

type Node=Record<string,unknown>;
type Box={x:number;y:number;w:number;h:number};
type Result={status:'unique';token:string;key:string}|{status:'missing'|'ambiguous'|'unavailable'};
type Tree={nodes:readonly Node[];children:(parent:Node)=>Node[];window:Node};
type Detail={panel:Node;flat?:Node;history?:Node};
type Hit=Detail&{list:Node;row:Node};
type Match=Hit&{tree:Tree;token:string;chosen?:true;bound?:ConversationChoice};
export type ConversationChoice={key:string;number:number};
export type ConversationOffer={status:'choose';key:string;options:{number:number;group?:string;box:Box}[]};
type WindowBinding={pid:number;window:number;stamp?:string;bundle?:string;frontTitle?:string;document?:string;
 x?:number;y?:number;width?:number;height?:number};
type Binding={ref:WindowBinding;snapshot?:string;choice?:ConversationChoice;preview?:boolean};
const lists=new Set(['AXList','AXTable','AXOutline']);
const rows=new Set(['AXLink','AXListItem','AXRow']);
const panelRoles=new Set(['AXWebArea','AXGroup','AXSplitGroup']);
const url=/(?:[a-z][a-z\d+.-]*:\/\/|^(?:mailto:|tel:|javascript:|data:|www\.|\/\/))/iu;

function frame(node:Node){
 const box=node.frame as Box|undefined;
 if(!box)return;
 const {x,y,w,h}=box;
 if([x,y,w,h].every(Number.isFinite)&&Number.isFinite(x+w)&&Number.isFinite(y+h)&&w>0&&h>0)return {x,y,w,h};
}
const inside=(outer:Box,inner:Box)=>inner.x>=outer.x-1&&inner.y>=outer.y-1&&
 inner.x+inner.w<=outer.x+outer.w+1&&inner.y+inner.h<=outer.y+outer.h+1;
const intersects=(a:Box,b:Box)=>a.x<b.x+b.w&&b.x<a.x+a.w&&a.y<b.y+b.h&&b.y<a.y+a.h;
const visible=(n:Node)=>n.hidden!==true&&n.visible!==false&&n.enabled!==false&&n.occluded!==true&&
 n.offscreen!==true&&n.is_password!==true&&n.sensitive!==true;
const linked=(n:Node)=>!!(n.url||n.href||n.link_url);
const navigates=(n:Node,label=n.label)=>linked(n)||
 [n.title,label,n.value,n.description,n.help].some(s=>typeof s==='string'&&url.test(s.trim()));
const press=(n:Node)=>Array.isArray(n.actions)&&n.actions.includes('AXPress');
const passiveActions=(n:Node)=>n.actions==null||Array.isArray(n.actions)&&n.actions.every(a=>a==='AXShowMenu'||a==='AXScrollToVisible');
const passive=(n:Node):n is Node&{label:string}=>n.role==='AXStaticText'&&visible(n)&&!linked(n)&&passiveActions(n)&&
 typeof n.label==='string'&&!!n.label.trim()&&n.label===n.value;
const staticText=(n:Node)=>passive(n)&&!navigates(n);
const firstName=(tree:Tree,row:Node)=>tree.children(row).find(n=>n.role==='AXStaticText');

function index(nodes:readonly Node[]):Tree|undefined{
 const children=new Map<number,Node[]>();
 let window:Node|undefined;
 for(const [i,node] of nodes.entries()){
  if(!node||node.element_index!==i||typeof node.role!=='string'||node.is_password===true||
    /AX(?:SecureTextField|Sheet|Dialog|SystemDialog|Popover|Drawer)/u.test(node.role+' '+node.subrole))return;
  if(node.role==='AXWindow'){
   if(window||node.parent_index!=null||node.subrole!=='AXStandardWindow'||!visible(node))return;
   window=node;
  }
  const parent=node.parent_index;
  if(parent==null)continue;
  if(typeof parent!=='number'||!Number.isSafeInteger(parent)||parent<0||parent>=i)return;
  const group=children.get(parent)??[];
  group.push(node);children.set(parent,group);
 }
 if(window)return {nodes,window,children:n=>children.get(n.element_index as number)??[]};
}

// Validate the entire path and the clipping bounds, including negative screen coordinates.
function exposed(tree:Tree,node:Node,box:Box,backdrop?:Node,ignoreContents=false,clipped?:Set<Node>){
 const parents=new Set<Node>();
 for(let current:Node|undefined=node;current;current=tree.nodes[current.parent_index as number]){
  const rect=frame(current);
  if(!visible(current)||!rect||!inside(rect,box))return false;
  parents.add(current);
  if(current===tree.window)break;
 }
 if(!parents.has(tree.window))return false;
 const retained=new Set<unknown>(),paragraphs=new Set<unknown>();
 if(node.role==='AXTextArea')paragraphs.add(node.element_index);
 for(const n of tree.nodes){
  if(n===backdrop||ignoreContents&&retained.has(n.parent_index)){
   retained.add(n.element_index);
   continue;
  }
  if(parents.has(n)||clipped?.has(n)||n.hidden===true||n.visible===false)continue;
  const rect=frame(n);
  // A rich editor may expose its own paragraphs after insertion. They
  // need not have an AXValue. Never accept an embedded control as text.
  if(paragraphs.has(n.parent_index)){
   if(!visible(n)||linked(n)||press(n)||n.editable===true||rect&&!inside(box,rect))return false;
   if(n.role==='AXGroup')paragraphs.add(n.element_index);
   else if(n.role!=='AXStaticText')return false;
   continue;
  }
  if(!rect||!intersects(rect,box))continue;
  // The target's own passive captions and avatar are part of its hit region.
  // Other branches, even a passive overlay, cannot vouch for an exposed row.
  if(n.parent_index===node.element_index&&!press(n)&&(n.role==='AXImage'||n.role==='AXStaticText'))continue;
  return false;
 }
 return true;
}

function targetToken(tree:Tree,row:Node){
 const token=row.element_token;
 if(typeof token!=='string'||!/^\S{1,256}:\d+$/u.test(token)||
    !token.endsWith(':'+row.element_index)||tree.nodes.some(n=>n!==row&&n.element_token===token))return;
 return token;
}

// Only a two-line row with an independent preview and a leading avatar or
// trailing metadata column qualifies. Body text can never select a row.
function rowToken(tree:Tree,list:Node,row:Node,name:string){
 const label=firstName(tree,row),box=frame(row),area=frame(list),window=frame(tree.window);
 if(!label||!staticText(label)||label.label!==name||!box||!area||!window||
    area.x+area.w>=window.x+window.w||box.w<area.w/2||!inside(area,box)||
    row.enabled!==true||!press(row)||typeof row.label!=='string'||
    !(row.label===name||row.label.startsWith(name+' ')))return;
 const title=frame(label);
 if(!title||!inside(box,title)||!exposed(tree,row,box))return;
 const children=tree.children(row);
 let preview:string|undefined,context=false;
 for(const child of children){
  if(!visible(child))continue;
  const b=frame(child);
  if(!b||!inside(box,b))continue;
  if(child.role==='AXImage'&&b.x+b.w<=title.x&&b.y<title.y+title.h&&b.y+b.h>title.y)context=true;
  if(child===label||!passive(child))continue;
  if(b.x>=title.x+title.w&&b.y<title.y+title.h&&b.y+b.h>title.y&&!navigates(child))context=true;
  if(b.y>=title.y+title.h-1&&Math.abs(b.x-title.x)<=title.h){
   if(preview!==undefined)return;
   preview=child.label;
  }
 }
 if(!preview||!context)return;
 // Some accessibility bridges repeat the whole row label as its description.
 // Only trim a proven passive suffix from identical copies of that label.
 const prefix=row.label.endsWith(' '+preview)?row.label.slice(0,-preview.length-1):row.label;
 const description=row.description===row.label?prefix:row.description;
 if(navigates({...row,description},prefix)||[row.title,description,row.help,row.value,prefix].some(v=>typeof v==='string'&&sensitiveEntry(v)))return;
 return snapshotRowToken(tree,list,row);
}

function snapshotRowToken(tree:Tree,list:Node,row:Node){
 const token=targetToken(tree,row);
 if(!token)return;
 const snapshot=token.slice(0,token.lastIndexOf(':'));
 if(tree.children(list).some(n=>rows.has(String(n.role))&&n.element_token!=null&&
    n.element_token!==snapshot+':'+n.element_index))return;
 return token;
}

const readOnlyLabel=(n:Node)=>n.focused!==true&&n.focusable!==true&&n.editable!==true&&n.is_editable!==true&&
 n.secure!==true&&n.is_secure!==true;

// Some sidebars compose a row from sender, body and an optional count.
// This proof is for excluding one passive body only. It never grants a row press.
function splitPreview(tree:Tree,list:Node,row:Node,title:Node,leaf:Node,snapshot:string){
 const area=frame(list),box=frame(row),window=frame(tree.window),top=frame(title);
 if(!area||!box||!window||!top||area.x+area.w>=window.x+window.w||box.w<area.w/2||
    !inside(area,box)||!inside(box,top)||!exposed(tree,row,box)||!staticText(title)||
    row.enabled!==true||!press(row)||linked(row)||row.editable===true||row.is_editable===true||
    snapshotRowToken(tree,list,row)!==snapshot+':'+row.element_index)return;
 const labels:Node[]=[],second:Node[]=[];
 let context=false;
 for(const child of tree.children(row)){
  const b=frame(child);
  if(!b||!inside(box,b)||!visible(child)||!readOnlyLabel(child)||!passiveActions(child)||
     linked(child)||tree.children(child).length)return;
  if(child.role==='AXImage'&&b.x+b.w<=top.x&&b.y<top.y+top.h&&b.y+b.h>top.y){context=true;continue;}
  if(!passive(child)||child.description&&child.description!==child.label||child!==leaf&&navigates(child))return;
  labels.push(child);
  if(child===title)continue;
  if(b.y>=top.y+top.h)second.push(child);
  else if(!second.length&&b.x>=top.x+top.w&&b.y+b.h>top.y)context=true;
  else return;
 }
 const [sender,body,count]=second;
 if(!context||labels[0]!==title||!sender||body!==leaf||second.length>3||
    count&&!/^\d{1,6}\+?$/u.test(String(count.label))||typeof leaf.label!=='string'||
    labels.map(n=>n.label).join(' ')!==row.label)return;
 const start=frame(sender)!,line=frame(body)!,end=count&&frame(count);
 if(Math.abs(start.x-top.x)>top.h||start.x+start.w>line.x||end&&line.x+line.w>end.x||
    second.some(n=>{const b=frame(n)!;return Math.abs(b.y+b.h/2-line.y-line.h/2)>Math.min(b.h,line.h)/3;}))return;
 const kept=labels.filter(n=>n!==leaf).map(n=>n.label).join(' ');
 if(navigates({...row,description:kept},kept)||sensitiveEntry(kept))return;
 return kept;
}

// AX may repeat a sequence of row labels as a passive list title. Verify
// the original row order up to this exact copy and leave the rest intact.
function projectListCopy(tree:Tree,list:Node,row:Node,kept:string){
 const text=list.label;
 if(typeof text!=='string'||text!==list.title||typeof row.label!=='string'||!visible(list)||
    !readOnlyLabel(list)||!passiveActions(list)||linked(list)||list.selected===true)return;
 const siblings=tree.children(list),i=siblings.indexOf(row);
 if(i<0||siblings.slice(0,i+1).some(n=>!rows.has(String(n.role))||typeof n.label!=='string'||!n.label))return;
 const before=i?siblings.slice(0,i).map(n=>n.label).join(' ')+' ':'';
 const entry=before+row.label;
 if(!text.startsWith(entry)||text.length>entry.length&&text[entry.length]!==' '||
    text.indexOf(row.label)!==before.length||text.lastIndexOf(row.label)!==before.length)return;
 const projected=before+kept+text.slice(entry.length);
 return {...list,label:projected,title:projected};
}

// A local recipient lookup or named composer does not need other chats'
// message snippets. Drop only a proven second line and its exact duplicate
// suffix. Leave the row title, metadata, actions and all other nodes intact.
export function privateConversationRows(nodes:Node[],name:string,snapshot:string,protectedText:(value:unknown)=>boolean){
 if(!validName(name)||!snapshot)return nodes;
 const candidates=nodes.filter(n=>n.role==='AXStaticText'&&protectedText(n.label));
 if(!candidates.length)return nodes;
 const tree=index(nodes);
 if(!tree)return nodes;
 const out=nodes.slice();
 const identity=(text:string)=>text.normalize('NFKC').replace(/\s+/gu,'').toLowerCase();
 for(const leaf of candidates){
  // URL text in a passive snippet cannot navigate. Link attributes and
  // every actionable descendant still veto exclusion.
  if(!passive(leaf)||leaf.editable===true||leaf.is_editable===true||leaf.focusable===true||
     leaf.is_secure===true||leaf.secure===true||tree.children(leaf).length||
     leaf.description&&leaf.description!==leaf.label)continue;
  const row=nodes[leaf.parent_index as number],list=row&&nodes[row.parent_index as number];
  if(!row||!list||!rows.has(String(row.role))||!lists.has(String(list.role))||
     row.selected===true||row.focused===true||row.secure===true||row.is_secure===true||
     typeof row.label!=='string'||
     row.description&&row.description!==row.label)continue;
  const header=detail(tree,list)?.flat,title=firstName(tree,row);
  if(!header||!title||title===leaf||typeof header.label!=='string'||!validName(header.label)||
     typeof title.label!=='string'||!validName(title.label)||
     identity(header.label)===identity(title.label)||identity(name)===identity(title.label))continue;
  const line=frame(leaf),top=frame(title),box=frame(row);
  if(!line||!top||line.y<top.y+top.h||!box||!inside(box,line))continue;
  let kept:string|undefined;
  if(Math.abs(line.x-top.x)<=top.h&&row.label.endsWith(' '+leaf.label)&&
     rowToken(tree,list,row,title.label)===snapshot+':'+row.element_index){
   kept=row.label.slice(0,-leaf.label.length-1);
   if(kept!==title.label&&!kept.startsWith(title.label+' '))continue;
  }else kept=splitPreview(tree,list,row,title,leaf,snapshot);
  if(!kept)continue;
  const copy=projectListCopy(tree,list,row,kept);
  if(copy)out[list.element_index as number]=copy;
  out[row.element_index as number]={...row,label:kept,description:row.description===row.label?kept:row.description};
  out[leaf.element_index as number]={...leaf,label:undefined,value:undefined,description:undefined};
 }
 return out;
}

// A status line has a leading icon and a smaller caption. Its caption
// cannot stand in for the title, even while the main name is missing.
function leadingIcons(peers:Node[],caption:Box){
 return peers.filter(n=>{
  const b=frame(n);
  if(n.role!=='AXImage'||!b||n.hidden===true||n.visible===false)return false;
  const gap=caption.x-b.x-b.w;
  return gap>=0&&gap<=caption.h&&Math.abs(b.y+b.h/2-caption.y-caption.h/2)<=caption.h/3;
 });
}
// A count beside a chat title may establish the layout when leaving
// a group. It is neither a second title nor evidence for a writable field.
function adjacentCount(tree:Tree,title:Box,text:Node,panel?:Node){
 if(!staticText(text)||typeof text.label!=='string'||!/^\([1-9]\d{0,5}\)$/u.test(text.label.normalize('NFKC')))return false;
 const b=frame(text)!;
 return b.x>=title.x+title.w&&b.x-title.x-title.w<=title.h&&b.h<=title.h&&b.w<=title.h*4&&
  Math.abs(b.y+b.h/2-title.y-title.h/2)<=title.h/5&&exposed(tree,text,b,panel,true);
}
function statusLine(tree:Tree,peers:Node[],title:Box,status:Node,bottom:number,panel?:Node){
 const caption=frame(status)!;
 if(!staticText(status)||caption.h>title.h*0.8||caption.y<title.y+title.h||caption.y+caption.h>bottom)return false;
 const icons=leadingIcons(peers,caption),icon=icons[0];
 if(icons.length!==1||!icon||!passiveActions(icon)||navigates(icon))return false;
 const b=frame(icon)!;
 return Math.abs(b.x-title.x)<=title.h/3&&b.y>=title.y+title.h&&b.y-title.y-title.h<=title.h&&
  b.y+b.h<=bottom&&b.h<=title.h&&b.h>=caption.h*0.75&&Math.abs(b.w-b.h)<=b.h/3&&
  exposed(tree,icon,b,panel,true)&&exposed(tree,status,caption,panel,true);
}

// Some split views keep an entire older web document mounted under the
// new header, message history and composer. These siblings must describe
// separate bands in the same column. Never infer the title from the history.
function flatHeader(tree:Tree,peers:Node[],body:Node,area:Box,panel?:Node,hasSend=false){
 const history=frame(body)!;
 const aligned=(b:Box)=>inside(area,b)&&b.w>=area.w*0.8;
 // The history group may itself support presses. Only its bounds are
 // evidence here. Never select the history group as an action target.
 if(!aligned(history)||history.y<=area.y||history.y-area.y>area.h/4)return;
 const siblings=peers.filter(n=>visible(n)&&frame(n)&&inside(area,frame(n)!));
 const editors=siblings.filter(n=>n.role==='AXTextArea'&&aligned(frame(n)!));
 const editor=editors[0]&&frame(editors[0]);
 if(editors.length!==1||!editor||editor.y<history.y+history.h-1||editor.y+editor.h<area.y+area.h*0.75)return;
 const titles=siblings.filter(n=>(n.role==='AXStaticText'||n.role==='AXHeading')&&frame(n)!.y<history.y)
  .sort((a,b)=>frame(a)!.y-frame(b)!.y);
 const [title,status]=titles;
 if(titles.length>2||!title||!staticText(title))return;
 const b=frame(title)!;
 if(leadingIcons(peers,b).length||status&&!statusLine(tree,peers,b,status,history.y,panel)&&
    (hasSend||!adjacentCount(tree,b,status,panel)))return;
 if(b.y+b.h>history.y||b.y-area.y>b.h*2||b.x>area.x+area.w/3||editor.h<b.h)return;
 const tools=siblings.some(n=>{
  if(n.role!=='AXLink'&&n.role!=='AXButton')return false;
  const r=frame(n)!;
  return r.x>=area.x+area.w/2&&r.x>=b.x+b.w&&r.y<b.y+b.h&&r.y+r.h>b.y&&r.y+r.h<=history.y;
 });
 // Only a native hit test may later disambiguate the old document's
 // contents. Any overlapping sibling outside that document is a veto.
 if((tools||hasSend)&&exposed(tree,title,b,panel,true))return title;
}

// A list inside the conversation itself can also contain sender names,
// avatars and snippets. Require an independent detail pane to its right.
function detail(tree:Tree,list:Node):Detail|undefined{
 const sidebar=frame(list),window=frame(tree.window),parent=tree.nodes[list.parent_index as number];
 if(!sidebar||!window||!parent)return;
 const peers=tree.children(parent);
 const candidates=peers.filter(n=>{
  if(!panelRoles.has(String(n.role))||!visible(n))return false;
  const b=frame(n);
  return b&&inside(window,b)&&b.x>=sidebar.x+sidebar.w-1&&b.w>=sidebar.w/2;
 });
 // A sectioned sidebar may begin well below the history. The enclosing
 // document must span the list, while the aligned history need only be
 // inside it and intersect it. flatHeader independently proves all bands.
 const panes=candidates.filter(n=>{
  const b=frame(n)!;
  const overlap=Math.min(b.y+b.h,sidebar.y+sidebar.h)-Math.max(b.y,sidebar.y);
  return overlap>=sidebar.h/2||n.role==='AXGroup'&&overlap>0&&candidates.some(p=>{
   const a=frame(p)!;
   return p.role==='AXWebArea'&&inside(a,b)&&a.y<=sidebar.y&&a.y+a.h>=sidebar.y+sidebar.h-1;
  });
 });
 if(panes.length===1){
  const panel=panes[0]!,area=frame(panel)!;
  // A partially rendered replacement must not expose the previous title.
  if(peers.some(n=>visible(n)&&(n.role==='AXTextArea'||n.role==='AXStaticText'||n.role==='AXHeading')&&
     frame(n)&&inside(area,frame(n)!)))return;
  return {panel};
 }
 const panel=panes.find(n=>n.role==='AXWebArea'),body=panes.find(n=>n.role==='AXGroup');
 if(panes.length!==2||!panel||!body)return;
 const flat=flatHeader(tree,peers,body,frame(panel)!,panel);
 if(flat)return {panel,flat,history:body};
}

function validName(name:string){
 return !!name&&name.trim()===name&&name.length<=128&&!/[\p{C}\p{Zl}\p{Zp}]/u.test(name)&&!url.test(name)&&!sensitiveEntry(name);
}

function namesakes(tree:Tree,name:string){
 const hits:Hit[]=[];
 let hasLists=false;
 for(const list of tree.nodes){
  if(!lists.has(String(list.role)))continue;
  hasLists=true;
  const pane=detail(tree,list);
  if(!pane)continue;
  for(const row of tree.children(list)){
   if(!rows.has(String(row.role)))continue;
   const first=firstName(tree,row);
   if(first&&(first.label===name||first.value===name))hits.push({list,row,...pane});
  }
 }
 return {hits,hasLists};
}

// A section heading must be outside every row. Only fixed category names
// may escape this process. A preview or profile caption is never a category.
const category=/^(?:同事|同事联系人|外部好友|外部联系人|好友|最近联系人|最近会话|联系人|群聊|群组|通讯录|常用联系人|组织成员|成员|Colleagues|External (?:friends|contacts)|Contacts|Recent contacts|Groups|Members)$/iu;
function groupFor(tree:Tree,list:Node,box:Box){
 const headings=tree.children(list).filter(n=>visible(n)&&(n.role==='AXHeading'||n.role==='AXStaticText')&&
  frame(n)&&frame(n)!.y+frame(n)!.h<=box.y).sort((a,b)=>frame(b)!.y-frame(a)!.y);
 const header=headings[0];
 if(!header||!passiveActions(header)||navigates(header))return;
 const text=header.role==='AXHeading'?firstName(tree,header)??header:header;
 if(text.role==='AXHeading'?(tree.children(text).length||text.value!=null&&text.value!==text.label):!passive(text))return;
 if(typeof text.label!=='string'||!category.test(text.label)||header.label&&header.label!==text.label)return;
 const rect=frame(text);
 if(!rect||!inside(frame(header)!,rect)||!exposed(tree,text,rect))return;
 return text.label;
}

const site=(n:Node)=>[n.role,n.subrole,frame(n)];
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');

// A number addresses a verified option, never a saved coordinate or a
// driver token. Rebuild the same ordered set from every fresh snapshot.
function choices(tree:Tree,hits:Hit[],name:string,{ref,snapshot,choice}:Binding):ConversationOffer|Match|undefined{
 const {pid,window,stamp,bundle,frontTitle,document,x,y,width,height}=ref;
 if(!hits.length||hits.length>9||!snapshot||!stamp||!bundle||frontTitle===undefined||
    x===undefined||y===undefined||width===undefined||height===undefined)return;
 const matches:{match:Match;group?:string;box:Box}[]=[];
 const identities=new Set<string>();
 const areas=new Map<Node,unknown>();
 for(const hit of hits){
  const {list,row,panel}=hit;
  const token=rowToken(tree,list,row,name);
  if(panel!==hits[0]!.panel||!token||token!==snapshot+':'+row.element_index)return;
  const rect=frame(row)!;
  const box=guidanceBox(rect,{x,y,width,height});
  if(!box)return;
  const group=groupFor(tree,list,rect);
  const id=typeof row.identifier==='string'&&validName(row.identifier)&&
    row.identifier!==name&&row.identifier!==token&&
    !tree.children(list).some(n=>n!==row&&n.identifier===row.identifier)?row.identifier:undefined;
  // Without independent distinguishing evidence a reordering of two
  // namesakes could preserve all visible positions and labels.
  // A single visible row can only carry a prior recipient across a pause
  // when the UI supplies a separate identity and selection state.
  if(hits.length===1?(!id||typeof row.selected!=='boolean'):(!id&&!group))return;
  identities.add(JSON.stringify([id,group]));
  if(!areas.has(list))areas.set(list,[site(list),tree.children(list).map(n=>[site(n),n.identifier,
    rows.has(String(n.role))?firstName(tree,n)?.label:undefined])]);
  matches.push({match:{...hit,tree,token,chosen:true},group,box});
 }
 if(identities.size!==hits.length)return;
 const selected=Array.from(areas.keys()).flatMap(list=>tree.children(list)).filter(n=>rows.has(String(n.role))&&n.selected===true);
 if(selected.length>1)return;
 matches.sort((a,b)=>a.box.y-b.box.y||a.box.x-b.box.x);
 const options=matches.map(({box,group},i)=>({number:i+1,box,...(group?{group}:{})}));
 // Selection is the expected effect of a click. Verify it separately
 // after dispatch while keeping the recipient and the ordered set fixed.
 const key=hash([pid,window,stamp,bundle,frontTitle,document,x,y,width,height,name,site(tree.window),
  site(hits[0]!.panel),Array.from(areas.values()),options,matches.map(m=>m.match.row.identifier)]);
 if(!choice){
  if(matches.length===1)return {...matches[0]!.match,bound:{key,number:1}};
  return {status:'choose',key,options};
 }
 if(choice.key!==key||!Number.isSafeInteger(choice.number)||choice.number<1||choice.number>hits.length)return;
 return matches[choice.number-1]!.match;
}

function find(tree:Tree,name:string,binding?:Binding):Match|ConversationOffer|'missing'|'ambiguous'|'unavailable'{
 if(!validName(name))return 'unavailable';
 const {hits,hasLists}=namesakes(tree,name);
 if(binding&&(hits.length>1||binding.choice||binding.preview)){
  const resolved=choices(tree,hits,name,binding);
  if(resolved)return resolved;
 }
 if(binding?.choice)return 'unavailable';
 if(hits.length>1)return 'ambiguous';
 const hit=hits[0];
 if(!hit)return hasLists?'missing':'unavailable';
 const token=rowToken(tree,hit.list,hit.row,name);
 return token?{tree,...hit,token}:'unavailable';
}

function targetFor(target:Match):Result{
 const {tree,list,panel,row,token}=target;
 const items=tree.children(list);
 // Snapshot tokens rotate. Do not bind the receipt to timestamps, unread
 // counters, preview text, or the composite accessibility label.
 const key=hash([site(tree.window),site(list),site(panel),items.indexOf(row),
  items.map(n=>[site(n),n.identifier,firstName(tree,n)?.label])]);
 return {status:'unique',token,key};
}

// Locate only the one-pixel remnants of scrolled-out text in a different
// conversation. Neither the history container nor visible text may be
// omitted from the safety scan. The caller must independently prove the
// origin title and empty native editor before considering any navigation.
export function recipientSidebar(nodes:readonly Node[],name:string){
 const tree=index(nodes);
 if(!tree)return;
 const match=find(tree,name);
 if(typeof match==='string'||'options' in match||match.row.selected===true)return;
 const source=recipientOrigin(tree,match,name);
 if(!source?.indices.size)return;
 const {indices,origin,body}=source;
 const target=targetFor(match);
 if(target.status!=='unique')return;
 return {indices,origin,key:hash([origin,body,target.key,match.row.identifier])};
}

function recipientOrigin(tree:Tree,pane:Detail,name:string,emptySearch=false){
 const {panel,flat,history}=pane;
 if(!flat||!history||typeof flat.label!=='string'||!validName(flat.label)||
    flat.label.normalize('NFKC')===name.normalize('NFKC')||linked(history))return;
 const area=frame(panel)!,box=frame(flat)!,body=frame(history)!;
 const parent=tree.nodes[history.parent_index as number]!;
 const fields=tree.children(parent).filter(n=>n.role==='AXTextArea'&&visible(n)&&frame(n)&&inside(area,frame(n)!));
 const field=fields[0];
 if(fields.length!==1||!field||field.enabled!==true||!press(field)||navigates(field)||
    field.is_secure===true||field.secure===true||field.value!=null&&field.value!==''||
    tree.children(field).some(n=>n.value||n.label))return;
 const editor=frame(field)!;
 if(!exposed(tree,field,editor,panel,true))return;
 // The same scroll clip can collapse several neighboring items onto
 // one edge. Their shared geometry is not a cover. This applies only to
 // siblings and their equally clipped descendants. All controls and
 // descendant text remain subject to the full safety scan.
 const edge=new Set(tree.children(history).filter(n=>{
  const b=frame(n);
  return b&&b.h<=1&&b.x>=body.x&&b.x+b.w<=body.x+body.w&&
    (b.y===body.y||b.y+b.h===body.y+body.h);
 }));
 const coincident=new Set(edge);
 for(const n of coincident){
  const parentBox=frame(n)!;
  for(const child of tree.children(n)){
   const b=frame(child);
   if(b&&b.h<=1&&b.y===parentBox.y&&inside(parentBox,b))coincident.add(child);
  }
 }
 // A visible history link can start at the same scroll edge as a clipped
 // line. For a separate empty search field only, allow that overlap without
 // adding the link or any of its content to the redacted indices.
 if(emptySearch)for(const link of tree.children(history)){
  const b=frame(link);
  if(link.role!=='AXLink'||!press(link)||!visible(link)||!b||b.h<=1||
     b.x<body.x||b.x+b.w>body.x+body.w||b.y<body.y||b.y+b.h>body.y+body.h||
     b.y!==body.y&&b.y+b.h!==body.y+body.h)continue;
  coincident.add(link);
  for(const child of tree.children(link)){
   const rect=frame(child);
   if((child.role==='AXImage'||child.role==='AXStaticText')&&visible(child)&&
      passiveActions(child)&&rect&&inside(b,rect))coincident.add(child);
  }
 }
 // The first visible line and the preceding clipped fragments can
 // share the scroll edge. Allow only passive leaves of this same
 // history when verifying an empty, independently bound search field.
 // Never redact the visible line or transfer this to a row click.
 if(emptySearch&&edge.size)for(const line of tree.children(history)){
  const b=frame(line);
  if(!b||b.h<=1||!inside(body,b)||!staticText(line)||tree.children(line).length||
     line.editable===true||line.is_editable===true||line.focusable===true||line.focused===true||
     line.is_secure===true||line.secure===true||line.is_password===true||
     line.description&&line.description!==line.label)continue;
  if(b.y===body.y||b.y+b.h===body.y+body.h)coincident.add(line);
 }
 const indices=new Set<number>();
 for(const n of edge){
  // A URL in plain prose is not itself an actionable link. Never
  // project a link role, URL attribute, press action or link descendant.
  if(!passive(n)||n.editable===true||n.is_editable===true||n.focusable===true||n.is_secure===true||
     n.secure===true||tree.children(n).length||n.description&&n.description!==n.label)continue;
  if(!exposed(tree,n,frame(n)!,panel,true,coincident))return;
  indices.add(n.element_index as number);
 }
 return {origin:{name:flat.label,box,editor},indices,body};
}

const searchName=(name:string)=>validName(name)&&/^[\p{L}\p{N}][\p{L}\p{N} ·_-]{0,39}$/u.test(name);
const searchRole=(field:Node)=>field.role==='AXSearchField'||field.role==='AXTextField'&&field.subrole==='AXSearchField';
const searchLabel=/^(?:搜索|查找|搜寻|search|find)(?:\s*(?:联系人|会话|消息|同事|contacts|messages|chats))?[.。…]*$/iu;
function searchFieldEvidence(tree:Tree,field:Node,name:string,snapshot:string){
 if(!searchRole(field)||!visible(field)||field.enabled!==true||!press(field)||navigates(field)||field.read_only===true||
    field.readonly===true||field.is_read_only===true||field.editable===false||field.is_editable===false||
    field.focusable===false||field.is_secure===true||field.secure===true)return;
 const meta=[field.placeholder,...[field.title,field.description,field.help,field.label].filter(v=>v!==field.value)]
  .filter(v=>v!=null&&v!=='');
 if(!meta.length||!meta.every(v=>typeof v==='string'&&searchLabel.test(v.trim())))return;
 const box=frame(field),token=targetToken(tree,field);
 if(!box||!token||token!==snapshot+':'+field.element_index||box.w<80||box.h<16||box.h>64||!exposed(tree,field,box))return;
 // Some drivers echo the placeholder as AXValue. This ambiguous state
 // never authorizes entry without an independent native empty-value proof.
 const state=field.value==null||field.value===''?'empty':field.value===field.placeholder?'placeholder':
  field.value===name?'matched':'occupied';
 return {state,box,token,role:String(field.role)};
}

// Only an explicit search field in the top chrome of the same verified
// conversation split is eligible. Nested web content, history and generic
// text fields must never receive a recipient's name.
export function recipientSearch(nodes:readonly Node[],name:string,snapshot:string){
 const tree=index(nodes);
 if(!tree||!searchName(name))return;
 const window=frame(tree.window);
 if(!window)return;
 const fields=nodes.filter(n=>{
  if(!visible(n)||!searchRole(n))return false;
  const parent=nodes[n.parent_index as number];
  return parent===tree.window||parent?.role==='AXWebArea'&&parent.parent_index===tree.window.element_index;
 });
 const field=fields[0];
 if(fields.length!==1||!field)return;
 const evidence=searchFieldEvidence(tree,field,name,snapshot);
 if(!evidence)return;
 const {box}=evidence;
 if(box.y-window.y>Math.min(96,window.h*0.16)||box.w>window.w*0.6)return;
 const parent=nodes[field.parent_index as number]!;
 const panels=tree.children(parent).flatMap(list=>{
  if(!lists.has(String(list.role))||!visible(list))return [];
  const pane=detail(tree,list);
  if(!pane?.history||!pane.flat||frame(pane.history)!.y<=box.y+box.h)return [];
  if(!tree.children(list).some(n=>{
   const first=firstName(tree,n)?.label;
   return rows.has(String(n.role))&&typeof first==='string'&&validName(first)&&rowToken(tree,list,n,first)?.startsWith(snapshot+':');
  }))return [];
  return [pane];
 });
 const pane=panels[0];
 if(!pane||panels.some(p=>p.history!==pane.history||p.flat!==pane.flat))return;
 const source=recipientOrigin(tree,pane,name,evidence.state==='empty'||evidence.state==='placeholder');
 if(!source)return;
 const {origin,indices,body}=source;
 return {origin,indices,...evidence,root:parent.element_index,history:pane.history!.element_index,
  key:hash([name,origin,body,site(tree.window),site(field),field.identifier,site(parent),field.placeholder])};
}

export type RecipientSearchRow={token:string;box:Box;group:string;identity?:string};
export type RecipientSearchResults={key:string;items:RecipientSearchRow[]};
const searchGroup=/^(?:同事|同事联系人|外部好友|外部联系人|好友|最近联系人|最近会话|联系人|常用联系人|组织成员|成员|Colleagues|External (?:friends|contacts)|Contacts|Recent contacts|Members)$/iu;
const windowScope=({pid,window,stamp,bundle,frontTitle,document,x,y,width,height}:WindowBinding)=>
 [pid,window,stamp,bundle,frontTitle,document,x,y,width,height];

export type RecipientPanelResults={key:string;displayOnly:true;items:{group:string;box:Box}[]};

// A query can reveal a trailing button inside the old search field. Derive
// its exact former width only from an isolated button and coincident icon.
// This does not grant a press on either and never skips a native readback.
function trailingButton(tree:Tree,peers:Node[],box:Box){
 const right=box.x+box.w;
 const buttons=peers.filter(n=>{
  const b=frame(n);
  return n.role==='AXButton'&&b&&b.x>=right&&b.x-right<=box.h/2&&
   b.h===b.w&&b.h>=8&&b.h<=box.h&&Math.abs(b.y+b.h/2-box.y-box.h/2)<=1;
 });
 const button=buttons[0];
 if(buttons.length!==1||!button||!press(button)||button.enabled!==true||navigates(button))return;
 const children=tree.children(button),icon=children[0],b=frame(button)!,image=icon&&frame(icon);
 if(children.length!==1||!icon||icon.role!=='AXImage'||!passiveActions(icon)||navigates(icon)||
    !image||image.x!==b.x||image.y!==b.y||image.w!==b.w||image.h!==b.h||
    tree.children(icon).length||!exposed(tree,icon,b)||!exposed(tree,button,b))return;
 const segment={x:right,y:box.y,w:b.x+b.w-right,h:box.h};
 if(segment.w>box.h||peers.some(n=>n!==button&&frame(n)&&intersects(segment,frame(n)!)))return;
 return b;
}

// An independent results panel can replace the entire conversation split.
// The caller must first establish the source and verify native field focus
// and contents. These checks alone do not authorize typing in the new pane.
function panelSite(nodes:readonly Node[],name:string,{ref,snapshot}:Binding){
 const tree=index(nodes);
 const {x,y,width,height}=ref;
 if(!tree||!searchName(name)||!snapshot||!ref.stamp||!ref.bundle||ref.frontTitle===undefined||
    x===undefined||y===undefined||width===undefined||height===undefined)return;
 const window=frame(tree.window);
 if(!window||window.x!==x||window.y!==y||window.w!==width||window.h!==height)return;
 const fields=nodes.filter(n=>searchRole(n)&&visible(n));
 const field=fields[0];
 if(fields.length!==1||!field||nodes.some(n=>n!==field&&visible(n)&&
    (n.role==='AXTextArea'||n.role==='AXTextField'||lists.has(String(n.role)))))return;
 const panel=nodes[field.parent_index as number],root=panel&&nodes[panel.parent_index as number];
 if(panel?.role!=='AXGroup'||!root||root.role!=='AXWebArea'||root.parent_index!==tree.window.element_index||
    navigates(panel))return;
 const area=frame(panel),evidence=searchFieldEvidence(tree,field,name,snapshot);
 if(!area||!evidence||!inside(window,area)||area.w<width/3||area.h<height/3)return;
 const {box}=evidence;
 if(box.w<area.w/2||box.y-area.y>2*box.h)return;
 const peers=tree.children(panel);
 // Independently named peer scopes separate contact results from ordinary
 // full-text matches. The labels must come from the controls themselves.
 const scope=(pattern:RegExp)=>{
  const buttons=peers.filter(n=>n.role==='AXButton'&&typeof n.label==='string'&&pattern.test(n.label));
  const button=buttons[0];
  if(buttons.length!==1||!button||button.enabled!==true||!press(button)||navigates(button))return;
  const b=frame(button),text=firstName(tree,button),caption=text&&frame(text);
  if(!b||b.y<box.y+box.h-1||b.y>box.y+2*box.h||!text||!staticText(text)||text.label!==button.label||
     !caption||!inside(b,caption)||!exposed(tree,button,b))return;
  return b;
 };
 const contacts=scope(/^(?:联系人|通讯录|Contacts|People)$/iu);
 const messages=scope(/^(?:聊天记录|消息|会话|Messages|Chat history|Chats)$/iu);
 if(!contacts||!messages||contacts.y>=messages.y+messages.h||messages.y>=contacts.y+contacts.h)return;
 const floor=Math.max(contacts.y+contacts.h,messages.y+messages.h);
 const identity=(rect:Box,button?:Box)=>hash([windowScope(ref),name,site(tree.window),site(root),site(panel),
  field.role,field.subrole,rect,field.identifier,field.placeholder,contacts,messages,button]);
 const button=trailingButton(tree,peers,box);
 const key=identity(box,button);
 const panelEmptyKey=button&&evidence.state==='matched'?
  identity({...box,w:button.x+button.w-box.x}):undefined;
 // Width can animate before the trailing icon becomes a complete AX
 // button. This digest may only request another read, never identify a row.
 const panelScope=identity({...box,w:0});
 return {tree,peers,floor,bounds:{x,y,width,height},field:{...evidence,key,panelEmptyKey,panelScope}};
}

export function recipientPanelField(nodes:readonly Node[],name:string,binding:Binding){
 return panelSite(nodes,name,binding)?.field;
}

// Flat web panels can expose no pressable result, just a section caption
// and a series of avatars with two aligned text lines. Only the first line
// can be a contact. Neither its AX token nor a synthetic click point leaves
// this path, even when a single matching name is visible.
export function recipientPanel(nodes:readonly Node[],name:string,binding:Binding){
 const siteInfo=panelSite(nodes,name,binding);
 if(!siteInfo||siteInfo.field.state!=='matched')return;
 const {tree,peers,floor,bounds,field}=siteInfo;
 const items:RecipientPanelResults['items']=[];
 const groups=new Set<string>();
 const layout:unknown[]=[];
 const images=peers.filter(n=>n.role==='AXImage'&&frame(n));
 for(const text of peers){
  if(text.label!==name&&text.value!==name)continue;
  const title=frame(text);
  if(!title||title.y<floor)continue;
  const avatars=images.filter(n=>{
   const b=frame(n)!;
   const gap=title.x-b.x-b.w;
   return gap>=0&&gap<=title.h&&Math.abs(b.y-title.y)<=title.h/3&&b.h>=title.h*1.75&&Math.abs(b.w-b.h)<=title.h/2;
  });
  const avatar=avatars[0];
  if(!avatar)continue;
  const icon=frame(avatar)!;
  // Any later left-aligned heading, including an unknown heading, ends
  // a contact section. Never borrow a category from above a history hit.
  const headings=peers.filter(n=>{
   const b=frame(n);
   return b&&(n.role==='AXStaticText'||n.role==='AXHeading')&&b.y>=floor&&
    b.y+b.h<=icon.y&&Math.abs(b.x-icon.x)<=title.h/3;
  }).sort((a,b)=>frame(b)!.y-frame(a)!.y);
  const heading=headings[0];
  if(!heading||typeof heading.label!=='string'||!searchGroup.test(heading.label))continue;
  const group=heading.label;
  if(avatars.length!==1||!visible(avatar)||!passiveActions(avatar)||navigates(avatar)||
     !staticText(heading)||!staticText(text)||text.label!==name||groups.has(group)||groups.size>=9)return;
  const details=peers.filter(n=>{
   const b=frame(n);
   return b&&n.role==='AXStaticText'&&Math.abs(b.x-title.x)<=title.h/3&&
    b.y>=title.y+title.h-1&&b.y+b.h<=icon.y+icon.h+1;
  });
  const detail=details[0];
  if(details.length!==1||!detail||!staticText(detail))return;
  for(const n of [heading,avatar,text,detail]){
   if(n.editable===true||n.is_editable===true||n.focusable===true||n.is_secure===true||n.secure===true||
      tree.children(n).length||!exposed(tree,n,frame(n)!))return;
  }
  const box=guidanceBox(title,bounds);
  if(!box)return;
  groups.add(group);
  items.push({group,box});
  layout.push([site(heading),site(avatar),site(text),site(detail),group]);
 }
 if(items.length<2)return;
 items.sort((a,b)=>a.box.y-b.box.y||a.box.x-b.box.x);
 const results:RecipientPanelResults={displayOnly:true,items,key:'panel:'+hash([field.key,layout,items])};
 return {...field,results};
}

// Match only literal, complete contact names in categorized result lists.
// A message snippet, clickable description or substring can never be a hit.
export function recipientResults(nodes:readonly Node[],name:string,{ref,snapshot}:Binding):RecipientSearchResults|undefined{
 const tree=index(nodes);
 const {x,y,width,height}=ref;
 if(!tree||!snapshot||!validName(name)||!ref.stamp||!ref.bundle||ref.frontTitle===undefined||
    x===undefined||y===undefined||width===undefined||height===undefined)return;
 const search=recipientSearch(nodes,name,snapshot);
 if(!search||search.state!=='matched')return;
 const items:RecipientSearchRow[]=[];
 const listsSeen:unknown[]=[];
 for(const list of tree.nodes){
  if(!lists.has(String(list.role)))continue;
  const rect=frame(list);
  if(!rect||rect.y<search.box.y+search.box.h-1)continue;
  const parent=nodes[list.parent_index as number];
  // Do not admit lists from the open conversation or a nested document.
  if(!parent||parent.element_index===search.history||
     !(parent.element_index===search.root||parent.role==='AXGroup'&&parent.parent_index===search.root&&
        rect.x<search.box.x+search.box.w&&rect.x+rect.w>search.box.x))continue;
  const peers=tree.children(list);
  let included=false;
  for(const row of peers){
   const first=firstName(tree,row);
   const named=typeof row.label==='string'&&(row.label===name||row.label.startsWith(name+' '));
   if(!named&&first?.label!==name&&first?.value!==name)continue;
   if(!rows.has(String(row.role))||!first||!named)return;
   const area=frame(row),caption=frame(first),token=targetToken(tree,row);
   if(!area||!caption||!staticText(first)||first.label!==name||!inside(area,caption)||!inside(rect,area)||
      !exposed(tree,row,area)||!press(row)||row.enabled!==true||navigates(row)||
      [row.label,row.value,row.help,row.description,row.title].some(v=>typeof v==='string'&&sensitiveEntry(v))||
      !token||token!==snapshot+':'+row.element_index)return;
   const sectioned=peers.some(n=>n.role==='AXHeading'||n.role==='AXStaticText');
   const group=sectioned?groupFor(tree,list,area):typeof list.label==='string'?list.label:undefined;
   const box=guidanceBox(area,{x,y,width,height});
   if(!group||!searchGroup.test(group)||!box)return;
   const identity=typeof row.identifier==='string'&&validName(row.identifier)&&row.identifier!==name&&row.identifier!==token&&
     !peers.some(n=>n!==row&&n.identifier===row.identifier)?hash(row.identifier):undefined;
   items.push({token,box,group,identity});
   if(!included){
    listsSeen.push([site(parent),site(list),peers.map(n=>[site(n),n.identifier,
     rows.has(String(n.role))?firstName(tree,n)?.label:undefined])]);
    included=true;
   }
   listsSeen.push([site(row),peers.indexOf(row),group,identity]);
   if(items.length>9)return;
  }
 }
 if(!items.length||new Set(items.map(i=>JSON.stringify([i.group,i.identity]))).size!==items.length)return;
 items.sort((a,b)=>a.box.y-b.box.y||a.box.x-b.box.x);
 return {items,key:'search:'+hash([windowScope(ref),search.key,listsSeen])};
}

function locatedChoice(tree:Tree,name:string,binding:Binding,proof?:RecipientSearchRow,duplicate=false){
 const match=find(tree,name);
 if(typeof match==='string'||'options' in match||match.row.selected!==true||!selectedDetail(match)||
    !binding.snapshot||!match.token.startsWith(binding.snapshot+':')||match.flat?.label!==name)return;
 const group=groupFor(tree,match.list,frame(match.row)!);
 const identity=typeof match.row.identifier==='string'&&validName(match.row.identifier)&&match.row.identifier!==name&&
   !tree.children(match.list).some(n=>n!==match.row&&n.identifier===match.row.identifier)?hash(match.row.identifier):undefined;
 if(proof){
  if(proof.identity?proof.identity!==identity:duplicate&&!group)return;
  if(group&&group!==proof.group)return;
 }
 const result=targetFor(match);
 if(result.status!=='unique')return;
 const title=frame(match.flat)!;
 return {title,choice:{key:'located:'+hash([windowScope(binding.ref),name,result.key,title,identity,group]),number:1}};
}

export function recipientLocated(nodes:readonly Node[],name:string,binding:Binding,row:RecipientSearchRow,duplicate:boolean){
 const tree=index(nodes);
 return tree&&locatedChoice(tree,name,binding,row,duplicate);
}

function selectedDetail(target:Match){
 const {tree,list,row}=target;
 if(target.chosen&&row.selected!==true)return false;
 return !tree.children(list).some(n=>n!==row&&rows.has(String(n.role))&&n.selected===true);
}

function opened(target:Match,name:string,hit?:Box):boolean{
 const {tree,panel,flat}=target,area=frame(panel)!;
 if(flat){
  if(flat.label!==name)return false;
  const b=frame(flat)!;
  if(hit)return b.x===hit.x&&b.y===hit.y&&b.w===hit.w&&b.h===hit.h;
  return exposed(tree,flat,b,panel);
 }
 if(hit)return false;
 // AX order need not match visual order. A heading takes precedence over
 // nearby body text. Without one, require a single top-level caption.
 const top=tree.children(panel).filter(n=>{
  if((n.role!=='AXHeading'&&n.role!=='AXStaticText')||!visible(n))return false;
  const b=frame(n);
  return b&&inside(area,b)&&b.y-area.y<=Math.min(area.h*0.15,b.h*2);
 });
 const headings=top.filter(n=>n.role==='AXHeading');
 const candidates=headings.length?headings:top;
 const title=candidates[0];
 if(candidates.length!==1||!title||press(title)||navigates(title))return false;
 if(title.label&&title.label!==name)return false;
 const caption=title.role==='AXHeading'?firstName(tree,title):title;
 if(!caption||!staticText(caption)||caption.label!==name)return false;
 const b=frame(caption);
 return !!b&&b.y-area.y<=Math.min(area.h*0.15,b.h*2)&&exposed(tree,caption,b);
}

// A single tree traversal supplies both the target and evidence. A flat
// title remains only a candidate until the native hit test verifies it.
export function conversationView(nodes:readonly Node[],name:string,binding?:Binding,hit?:Box):
 {target:Result;candidate?:Box;opened:boolean;offer?:ConversationOffer;bound?:ConversationChoice}{
 const tree=index(nodes);
 const match=tree?find(tree,name,binding):'unavailable';
 if(typeof match==='string')return {target:{status:match},opened:false};
 if('options' in match)return {target:{status:'ambiguous'},opened:false,offer:match};
 const selected=selectedDetail(match);
 return {target:targetFor(match),bound:match.bound,candidate:selected&&match.flat?.label===name?frame(match.flat):undefined,
  opened:selected&&opened(match,name,hit)};
}

export const conversationTarget=(nodes:readonly Node[],name:string)=>conversationView(nodes,name).target;
export const conversationTitle=(nodes:readonly Node[],name:string)=>conversationView(nodes,name).candidate;
export const conversationOpened=(nodes:readonly Node[],name:string,hit?:Box)=>conversationView(nodes,name,undefined,hit).opened;

type Composer={name:string;title:Box;editor:Box;token:string;send?:Box};
const sendLabel=(v:unknown)=>typeof v==='string'&&/^(?:发送|發送|send)$/iu.test(v);

// The active conversation can outlive the sidebar and the previous
// document. Verify the four sibling bands independently of either. The
// caller still checks the native title hit and editor digest before writing.
function composerAt(tree:Tree,field:Node,expectedText?:string):Composer|undefined{
 const parent=tree.nodes[field.parent_index as number],editor=frame(field);
 const token=targetToken(tree,field);
 if(!parent||!(parent===tree.window||panelRoles.has(String(parent.role)))||!editor||!token||!visible(field)||field.enabled!==true||!press(field)||linked(field)||
    field.editable===false||field.is_editable===false||field.read_only===true||field.readonly===true||
    field.is_read_only===true||field.focusable===false||
    field.is_secure===true||field.secure===true)return;
 // AXValue and paragraph text belong to the draft, never to the selector.
 // Some web views echo AXValue as the accessible label. Only a receipt
 // for this exact write can ignore the duplicate, never a preflight.
 const label=expectedText&&field.value===expectedText&&field.label===expectedText?undefined:field.label;
 if([field.subrole,label,field.title,field.description,field.value_description,field.placeholder,field.help,field.identifier].some(v=>
    typeof v==='string'&&(sensitiveEntry(v)||url.test(v.trim())||/搜索|查找|search|secure|password/iu.test(v))))return;
 const peers=tree.children(parent);
 const snapshot=token.slice(0,token.lastIndexOf(':'));
 if(peers.some(n=>n.element_token!=null&&n.element_token!==snapshot+':'+n.element_index))return;
 const histories=peers.filter(n=>{
  const b=frame(n);
  if(!b||n.role!=='AXGroup'||!visible(n)||b.h<editor.h)return false;
  const gap=editor.y-b.y-b.h;
  return gap>=-1&&gap<=editor.h&&Math.abs(b.x-editor.x)<=editor.w/20&&Math.abs(b.w-editor.w)<=editor.w/10;
 });
 const body=histories[0];
 if(histories.length!==1||!body)return;
 const history=frame(body)!;
 const buttons=peers.filter(n=>{
  const b=frame(n);
  if(!b||n.role!=='AXButton'||n.hidden===true||n.visible===false)return false;
  const gap=b.y-editor.y-editor.h;
  return gap>=-1&&gap<=b.h&&b.x>=editor.x+editor.w/2&&b.x+b.w<=editor.x+editor.w+1&&
   [n.label,n.title].some(sendLabel);
 });
 const send=buttons[0];
 if(buttons.length!==1||!send||navigates(send)||send.sensitive===true||send.occluded===true||send.offscreen===true||
    [send.label,send.title].some(v=>v!=null&&!sendLabel(v)))return;
 const button=frame(send)!;
 const shells=peers.filter(n=>n.role==='AXWebArea'&&visible(n)&&frame(n)&&inside(frame(n)!,history)&&inside(frame(n)!,button));
 if(shells.length>1)return;
 const shell=shells[0];
 const top=peers.filter(n=>{
  const b=frame(n);
  return b&&visible(n)&&n.role==='AXStaticText'&&b.x>=history.x-1&&b.x<=history.x+history.w/3&&
   b.y+b.h<=history.y&&history.y-b.y<=b.h*4;
 });
 if(!top.length||top.length>2)return;
 top.sort((a,b)=>frame(a)!.y-frame(b)!.y);
 const title=frame(top[0]!)!;
 const area={x:history.x,y:title.y,w:history.w,h:button.y+button.h-title.y};
 const header=flatHeader(tree,peers,body,area,shell,true);
 if(!header||header!==top[0]||typeof header.label!=='string'||!validName(header.label)||
    !exposed(tree,field,editor,shell,true))return;
 const result={name:header.label,title,editor,token};
 if(send.enabled===false)return result;
 if(!press(send)||!exposed(tree,send,button,shell,true))return;
 return {...result,send:button};
}

// An already open conversation can have no stable row ID. Its exact
// current header, visible row, list order and non-empty history together
// bind a read-only preview. This proof can never authorize navigation.
export function activeConversation(nodes:readonly Node[],name:string,binding:Binding){
 const tree=index(nodes);
 if(!tree||!binding.ref.stamp||!binding.ref.bundle)return;
 const match=find(tree,name);
 if(!match||typeof match==='string'||'options' in match||!selectedDetail(match)||match.flat?.label!==name||
    !binding.snapshot||!match.token.startsWith(binding.snapshot+':')||!match.history)return;
 const history=tree.children(match.history).filter(n=>n.role==='AXStaticText'&&typeof n.value==='string'&&n.value!==name);
 if(!history.length)return;
 const target=targetFor(match);
 if(target.status!=='unique')return;
 return {key:'active:'+hash([windowScope(binding.ref),name,target.key,site(match.flat),match.row.selected,
  match.row.identifier,history.map(n=>n.value)]),number:1};
}

export function conversationComposer(nodes:readonly Node[],name?:string,expectedText?:string,binding?:Binding):Composer|undefined{
 const tree=index(nodes);
 if(!tree)return;
 let result:Composer|undefined;
 for(const field of nodes){
  if(field.role!=='AXTextArea')continue;
  const candidate=composerAt(tree,field,expectedText);
  if(!candidate)continue;
  if(result)return;
  result=candidate;
 }
 if(!result||name!==undefined&&result.name!==name)return;
 if(binding?.choice){
  if(!name)return;
  if(binding.choice.key.startsWith('active:')){
   const active=activeConversation(nodes,name,binding);
   if(!active||active.key!==binding.choice.key||binding.choice.number!==1)return;
   const view=conversationView(nodes,name,undefined,result.title);
   return view.opened?result:undefined;
  }
  if(binding.choice.key.startsWith('located:')){
   const live=locatedChoice(tree,name,binding);
   if(!live||live.choice.key!==binding.choice.key||binding.choice.number!==1||
      live.title.x!==result.title.x||live.title.y!==result.title.y||
      live.title.w!==result.title.w||live.title.h!==result.title.h)return;
   return result;
  }
  const match=find(tree,name,binding);
  if(typeof match==='string'||'options' in match||!selectedDetail(match)||match.flat?.label!==name||
     !opened(match,name,result.title))return;
 }else if(name){
  // Even a partially rendered sidebar can veto a named write. Its entries
  // cannot authorize a click until the full split-view checks pass.
  let count=0;
  for(const list of nodes){
   if(!lists.has(String(list.role)))continue;
   const area=frame(list);
   if(!area||area.x+area.w>result.editor.x+1)continue;
   for(const row of tree.children(list)){
    if(!rows.has(String(row.role)))continue;
    const first=firstName(tree,row);
    if(first&&(first.label===name||first.value===name)&&++count>1)return;
   }
  }
 }
 return result;
}
