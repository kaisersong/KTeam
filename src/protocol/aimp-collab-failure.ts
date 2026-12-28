const prefix='AIMP-COLLAB/1\n';
const stages:Record<string,string>={draft:'初稿',review:'互评',result:'修订'};
const reasons:Record<string,string>={
 timeout:'模型处理超时',model_error:'模型调用失败',invalid_output:'模型输出未通过校验',
};

// This decoder has no authority to change a job. Keep the host and preview
// on the same closed vocabulary and never interpolate a remote error string.
export function collaborationFailure(body:string,id:string,slot:string){
 if(!body.startsWith(prefix)||body.length>4000)return;
 const json=body.slice(prefix.length);
 try{
  const data=JSON.parse(json);
  if(data?.kind!=='failure'||data.id!==id||data.slot!==slot||!['a','b'].includes(slot)||
   typeof data.step!=='string'||!Object.hasOwn(stages,data.step)||
   typeof data.code!=='string'||!Object.hasOwn(reasons,data.code)||
   (data.attempt!==1&&data.attempt!==2)||Object.keys(data).length!==6)return;
  // JSON.parse collapses duplicate keys. Six keys and five string values
  // must be present exactly once, in any order.
  if(json.match(/"(?:[^"\\]|\\.)*"/gu)?.length!==11)return;
  return stages[data.step]+'阶段'+reasons[data.code]+'，已尝试 '+data.attempt+' 次。';
 }catch{return;}
}
