import {useEffect,useMemo,useRef,useState} from "react";
import {FlatList, Keyboard, Platform, StyleSheet, Text, TextInput, View} from "react-native";
import {Search, X} from "lucide-react-native";
import {messageDisplayText,attachmentMessageView} from "../../src/protocol/message-attachments";
import {matchesQuery} from "../../src/protocol/mobile-navigation";
import {mobileMethodUnavailable} from "./chat-interaction";
import {TouchButton} from "./touch";
import type {ToolProps} from "./conversation-tools";

type Colors = ToolProps["colors"];

export function Choices<T extends string>({colors,options,value,onChange}:{
 colors:Colors;options:readonly T[];value:T;onChange:(key:T)=>void
}){
 return <View style={s.tabs}>
  {options.map(option=><TouchButton accessibilityRole="tab" key={option} accessibilityLabel={option}
   accessibilityState={{selected:option===value}} onPress={()=>{Keyboard.dismiss();onChange(option);}}
   style={[s.tab,{backgroundColor:option===value?colors.user:"transparent"}]}>
   <Text style={{color:option===value?colors.green:colors.muted,fontWeight:option===value?"600":"400",fontSize:14}}>{option}</Text>
  </TouchButton>)}
 </View>;
}

export function QueryField({colors,label,value,onChange,autoFocus=false,placeholder=label}:{
 colors:Colors;label:string;value:string;onChange:(value:string)=>void;autoFocus?:boolean;placeholder?:string
}){
 return <View style={[s.search,{backgroundColor:colors.panel,borderColor:colors.line}]}>
  <Search size={18} color={colors.muted}/>
  <TextInput accessibilityLabel={label} placeholder={placeholder} placeholderTextColor={colors.muted}
   autoFocus={autoFocus} autoCorrect={false} autoCapitalize="none" returnKeyType="search"
   autoComplete="off" style={[s.field,{color:colors.text,...(Platform.OS==="web"?{outlineColor:colors.green,borderRadius:8}:{})}]} value={value} onChangeText={onChange}/>
  {!!value&&<TouchButton accessibilityRole="button" accessibilityLabel="清空搜索" style={s.clear} onPress={()=>onChange("")}>
   <X size={18} color={colors.muted}/>
  </TouchButton>}
 </View>;
}

function excerpt(text:string, query:string){
 const first=query.toLowerCase().trim().split(/\s+/)[0];
 const pos=first?text.toLowerCase().indexOf(first):0;
 return pos>36?"…"+text.slice(pos-24):text;
}

export function MessageSearch({colors,messages,author,onReply,onOpen,offline,loading,more,failed,load,draftReady,call,roomId}:{
 colors:Colors;messages:any[];author:(message:any)=>string;onReply:(message:any)=>void;
 onOpen:(message:any)=>void;offline:boolean;loading:boolean;more:boolean;failed:boolean;
 load:()=>void;draftReady:boolean;call:ToolProps["call"];roomId:string;
}){
 const [query,setQuery]=useState("");
 const [expanded,expand]=useState<string>();
 const [mode,setMode]=useState<"已加载"|"全部正文">("已加载");
 const [limitedRoom,setLimitedRoom]=useState<string>();
 const localOnly=limitedRoom===roomId;
 const remote=mode==="全部正文"&&!offline&&!localOnly;
 const keyword=query.trim();
 const [page,setPage]=useState<{keyword:string;messages:any[];nextBefore?:number}>();
 const [reading,setReading]=useState(false),[error,setError]=useState("");
 const generation=useRef(0);
 const read=async(before?:number)=>{
  const current=++generation.current;
  setReading(true);setError("");
  try{
   const response=await call("messages.search",{roomId,query:keyword,...(before?{before}:{})});
   if(current!==generation.current)return;
   setPage(previous=>({keyword,nextBefore:response.nextBefore,
    messages:before&&previous?.keyword===keyword?[...previous.messages,...response.messages]:response.messages}));
  }catch(reason){
   if(current!==generation.current)return;
   if(mobileMethodUnavailable(reason)){
    setLimitedRoom(roomId);
    setMode("已加载");
   }else setError("无法读取历史记录，请重试或切换到已加载的消息。");
  }finally{if(current===generation.current)setReading(false);}
 };
 useEffect(()=>{
  setPage(undefined);setError("");setReading(false);expand(undefined);
  if(!remote||!keyword||keyword.length>256)return;
  setReading(true);
  const timer=setTimeout(()=>void read(),320);
  return ()=>{clearTimeout(timer);generation.current++;};
 },[roomId,remote,keyword,call]);
 const loaded=useMemo(()=>new Set(messages.map(item=>item.messageId)),[messages]);
 const source=remote?(page?.keyword===keyword?page.messages:[]):messages;
 const rows=useMemo(()=>source.map(message=>({
  message,name:author(message),text:messageDisplayText(message),
  files:attachmentMessageView(message)?.attachments.map(file=>file.name).join(" "),
 })),[source,author]);
 const filtered=useMemo(()=>remote?rows:rows.filter(item=>matchesQuery(query,item.text,item.name,item.files)),[remote,rows,query]);
 const toggle=(id:string)=>expand(expanded===id?undefined:id);
 return <View style={{flex:1}}>
  <View style={{paddingHorizontal:16,paddingVertical:10,gap:10}}>
   {!offline&&!localOnly&&<Choices colors={colors} options={["已加载","全部正文"] as const} value={mode} onChange={setMode}/>}
   <QueryField colors={colors} label="搜索聊天记录" placeholder={remote?"搜索当前会话全部正文":"输入关键词、成员或附件名"} value={query} onChange={setQuery} autoFocus/>
   <Text accessibilityLiveRegion="polite" style={{color:colors.muted,fontSize:13}}>
    {remote?(keyword.length>256?"关键词请控制在 256 个字符内":reading?"正在搜索…":error||(!keyword?"按完整关键词搜索消息正文":"已找到 "+filtered.length+" 条"+(page?.nextBefore?"，还可读取更早结果":""))):
     (offline?"离线 · 仅搜索本机记录":(localOnly?"当前电脑不支持全文搜索，仅查已加载的消息。\n":"")+"已加载 "+rows.length+" 条")+(keyword?" · 匹配 "+filtered.length+" 条":"")}
   </Text>
  </View>
  <FlatList key={query.trim()} data={filtered} keyExtractor={row=>row.message.messageId}
   keyboardDismissMode="on-drag" keyboardShouldPersistTaps="handled" contentContainerStyle={{paddingHorizontal:16,paddingBottom:26}}
   ListEmptyComponent={remote?undefined:<Text style={[s.empty,{color:colors.muted}]}>{keyword?"已加载的消息里没有匹配项":"暂无可搜索的消息"}</Text>}
   renderItem={({item})=><View style={[s.result,{backgroundColor:colors.panel,borderColor:colors.line}]}>
    <TouchButton accessibilityRole="button" accessibilityHint="展开或收起原文"
     accessibilityState={{expanded:expanded===item.message.messageId}} style={{gap:6,padding:12,paddingBottom:4}}
     onPress={()=>toggle(item.message.messageId)}>
     <Text numberOfLines={1} style={{color:colors.muted,fontSize:13}}>{item.name}{item.message.createdAt&&" · "+new Date(item.message.createdAt).toLocaleString("zh-CN")}</Text>
     <Text numberOfLines={expanded===item.message.messageId?undefined:3} selectable style={{color:colors.text,lineHeight:22,fontSize:15}}>
      {expanded===item.message.messageId?item.text:excerpt(item.text,query)}
     </Text>
     {!!item.files&&<Text numberOfLines={2} style={{color:colors.muted}}>附件 · {item.files}</Text>}
    </TouchButton>
    <View style={{flexDirection:"row",justifyContent:"flex-end"}}>
     <TouchButton accessibilityRole="button" style={s.action} onPress={()=>loaded.has(item.message.messageId)?onOpen(item.message):toggle(item.message.messageId)}>
      <Text style={{color:colors.green}}>{loaded.has(item.message.messageId)?"定位到会话":expanded===item.message.messageId?"收起原文":"查看原文"}</Text>
     </TouchButton>
     <TouchButton accessibilityRole="button" disabled={!draftReady} style={s.action} onPress={()=>onReply(item.message)}>
      <Text style={{color:draftReady?colors.green:colors.muted}}>回复</Text>
     </TouchButton>
    </View>
   </View>}
   ListFooterComponent={remote?(page?.nextBefore||error?<TouchButton accessibilityRole="button" style={s.action} disabled={reading} onPress={()=>void read(page?.nextBefore)}>
    <Text style={{color:colors.green}}>{reading?"正在读取…":error?"重试搜索":"读取更早的结果"}</Text>
   </TouchButton>:undefined):more&&!offline?<TouchButton accessibilityRole="button" style={s.action} disabled={loading} onPress={load}>
    <Text style={{color:colors.green}}>{loading?"正在读取…":failed?"读取失败，重试":"搜索更早的消息"}</Text>
   </TouchButton>:undefined}/>
 </View>;
}

const s=StyleSheet.create({
 tabs:{flexDirection:"row",gap:4,marginBottom:10},
 tab:{flex:1,minHeight:44,borderRadius:14,alignItems:"center",justifyContent:"center"},
 search:{flexDirection:"row",alignItems:"center",paddingLeft:14,gap:8,borderWidth:StyleSheet.hairlineWidth,borderRadius:18,minWidth:0},
 field:{flex:1,minWidth:0,fontSize:16,minHeight:44,paddingVertical:9},
 clear:{width:44,minHeight:44,alignItems:"center",justifyContent:"center"},
 empty:{textAlign:"center",marginVertical:20,lineHeight:22},
 result:{borderRadius:16,borderWidth:StyleSheet.hairlineWidth,marginBottom:10},
 action:{minHeight:44,paddingHorizontal:14,alignItems:"center",justifyContent:"center"},
});
