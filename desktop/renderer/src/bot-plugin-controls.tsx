import {ArrowDown,ArrowUp,BookOpen,Boxes,ChartNoAxesCombined,CalendarDays,Folder,GitBranch,List,
 Newspaper,Orbit,Pin,PinOff,Search,Ticket,ClipboardCheck,type LucideIcon} from 'lucide-react';
import {botMenuLimit,type BotMenuIcon,type BotPluginLayout,type MenuPreference} from '../../../src/protocol/bot-plugins';

export const menuIcons:Record<BotMenuIcon,{Icon:LucideIcon;name:string}>={
 newspaper:{Icon:Newspaper,name:'报纸'},orbit:{Icon:Orbit,name:'星云'},chart:{Icon:ChartNoAxesCombined,name:'图表'},
 calendar:{Icon:CalendarDays,name:'日历'},book:{Icon:BookOpen,name:'书本'},ticket:{Icon:Ticket,name:'工单'},
 list:{Icon:List,name:'列表'},search:{Icon:Search,name:'搜索'},folder:{Icon:Folder,name:'文件夹'},
 boxes:{Icon:Boxes,name:'应用'},branch:{Icon:GitBranch,name:'分支'},review:{Icon:ClipboardCheck,name:'评审'},
};

export function BotMenuMark({icon,size=18}:{icon:BotMenuIcon;size?:number}){
 const {Icon}=menuIcons[icon];
 return <Icon size={size} aria-hidden="true"/>;
}

export function BotMenuButtons({menus,open,source}:{menus:MenuPreference[];open:(key:string)=>void;source?:(key:string,title:string)=>string}){
 return <>{menus.map(({key,title,icon})=>
  <button key={key} type="button" className="icon-button" title={source?title+' · '+source(key,title):title} aria-label={title} aria-haspopup="dialog"
   onClick={()=>open(key)}><BotMenuMark icon={icon}/></button>
 )}</>;
}

export function sortedMenus(layout:BotPluginLayout){
 const order=new Map(layout.pinned.map((key,index)=>[key,index]));
 return [...layout.entries].sort((a,b)=>(order.get(a.key)??Infinity)-(order.get(b.key)??Infinity));
}

export function PinControls({layout,entry,onChange,busy}:{layout:BotPluginLayout;entry:MenuPreference;busy:boolean;onChange:(layout:BotPluginLayout)=>void}){
 const {pinned}=layout,index=pinned.indexOf(entry.key),fixed=index>=0,full=!fixed&&pinned.length>=botMenuLimit;
 const label=full?'已固定 '+botMenuLimit+' 项，请先取消一项':(fixed?'取消固定':'固定到顶栏')+' · '+entry.title;
 const move=(offset:number)=>{
  const next=pinned.filter(key=>key!==entry.key);
  next.splice(index+offset,0,entry.key);
  onChange({...layout,pinned:next});
 };
 return <span className="bp-pin-controls">
  {fixed&&pinned.length>1&&<>{[-1,1].map(offset=>{
   const name=(offset<0?'前移':'后移')+' · '+entry.title,Icon=offset<0?ArrowUp:ArrowDown;
   return <button type="button" key={offset} title={name} aria-label={name} className="icon-button"
    disabled={busy||index+offset<0||index+offset>=pinned.length} onClick={()=>move(offset)}><Icon size={14}/></button>;
  })}</>}
  <button type="button" className="icon-button" title={label} aria-label={label} aria-pressed={fixed}
   disabled={busy||full} onClick={()=>onChange({...layout,pinned:fixed?pinned.filter(key=>key!==entry.key):[...pinned,entry.key]})}>
   {fixed?<PinOff size={15}/>:<Pin size={15}/>}
  </button>
 </span>;
}
