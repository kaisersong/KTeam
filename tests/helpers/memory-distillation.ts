import type {ServerResponse} from 'node:http';

// A chat session can also issue a stateless, tool-free distillation request.
// Complete that request separately from the fixture's pending chat replies.
export function respondToDistillation(raw:string,res:ServerResponse):boolean {
 const request=JSON.parse(raw);
 const prompt=request.messages?.at(-1)?.content;
 if(request.tools?.length||typeof prompt!=='string'||!prompt.startsWith('从以下对话中提取关键记忆点'))return false;
 const content=JSON.stringify({summaries:[{kind:'event',summary:'本轮核对完成',tags:[]}]});
 res.writeHead(200,{'content-type':'text/event-stream'});
 for(const choice of [{index:0,delta:{role:'assistant',content},finish_reason:null},{index:0,delta:{},finish_reason:'stop'}]){
  res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:request.model,choices:[choice]})+'\n\n');
 }
 res.end('data: [DONE]\n\n');
 return true;
}
