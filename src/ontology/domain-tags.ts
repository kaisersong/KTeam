import {entityKey,incidentalSubject} from './mentions.js';

// Display facets only. Neither a classification nor its absence is a scope,
// a source of facts, or a condition for granting access to a topic.
const areas = [
  ['产品与研发', /产品|研发|开发|编程|代码|接口|技术架构|版本|上线|灰度|测试|联调|迭代|功能|软件|应用开发|模型训练|算法|插件|智能体|大模型|人工智能|工程师|\b(?:api|sdk|devops|bug|llm|ai|agent|product|engineering)\b/iu],
  ['销售与客户', /客户|销售|销额|回款|渠道|商机|招投标|投标|售前|售后|续费|客单价|客诉|签约|经销商|商务|订单|成交|\b(?:crm|sales|customer|pipeline)\b/iu],
  ['市场与品牌', /市场|营销|品牌|获客|推广|投放|宣传|广告|公关|展会|发布会|路演|媒体|直播|流量|转化率|\b(?:marketing|campaign|brand)\b/iu],
  ['财务与经营', /财务|财年|财报|营收|收入|收款|利润|预算|结算|核算|资金|毛利|发票|报销|成本|现金流|税务|应收|应付|营业额|经营|会计|定价|\b(?:revenue|arr|mrr|finance|budget|costs?)\b/iu],
  ['组织与人事', /人力|人事|干部|招聘|薪酬|团队建设|组织架构|考核|面试|绩效|培训|人才|入职|离职|员工|岗位|考勤|职级|\b(?:hr|payroll|hiring|recruitment)\b/iu],
  ['供应链与采购', /采购|供应商|供应链|库存|生产计划|物料|仓储|物流|制造|质检|仓库|发货|交货|配送|备货|\b(?:supplier|inventory|procurement|logistics|supply chain)\b/iu],
  ['项目与交付', /项目|里程碑|排期|交付|验收|实施|进度|复盘|工单|落地|部署|运维|巡检|故障|迁移|维修|\b(?:milestone|project|delivery|deployment)\b/iu],
  ['法务与安全', /法律|法务|合同|协议|合规|风险|风控|审计|监管|授权|安全|隐私|权限|漏洞|知识产权|专利|\b(?:legal|contract|security|privacy|compliance)\b/iu],
  ['数据与分析', /数据|指标|埋点|报表|数仓|看板|统计|分析|度量|活跃率|留存率|\b(?:data|analytics|dashboard|metrics?|dau|mau)\b/iu],
] as const;

export const unclassified = '待识别';
const normalize = (value:string) => value.normalize('NFKC').trim().replace(/[\s\p{Zs}]+/gu,' ');
const byName = (a:string,b:string) => a.localeCompare(b,'zh-CN');

export function domainTags(term:string, context=''):string[] {
  const title=normalize(term), detail=normalize(context);
  const primary:string[]=[], secondary:string[]=[];
  for (const [area,pattern] of areas) {
    if (pattern.test(title)) primary.push(area);
    else if (detail && pattern.test(detail)) secondary.push(area);
  }
  // Prefer a named subject over an incidental word in a long definition.
  const tags=primary.concat(secondary.slice(0,primary.length ? 1 : 2)).slice(0,3);
  return tags.length ? tags : [unclassified];
}

export function tagCounts(groups:Iterable<string[]>) {
  const counts=new Map<string,number>();
  for (const tags of groups) for (const tag of tags) counts.set(tag,(counts.get(tag)??0)+1);
  return [...counts].map(([label,count])=>({label,count})).sort((a,b)=>
    Number(a.label===unclassified)-Number(b.label===unclassified) || b.count-a.count || byName(a.label,b.label));
}

export function matchesTopic(name:string,query:string) {
  const key=(value:string)=>normalize(value).replace(/\s+/gu,'').toLowerCase();
  return key(name).includes(key(query));
}

const common=/^(?:同事|大家|成员|同学|老师|经理|同仁|领导|同伴|同事们|先生|女士|主任|总监|本人|代表|我们|你们|他们|各位|人员|联系人|用户|参会人|负责人|部门|工作组|群组|群里|线上|线下|内部|外部|集团|组织|中心|办公室|会议室|本次|每日|月度|季度|年度|每周|协同|事项|专题|建设|协调|活动|研讨|准备|材料|策略|检查|申请|设计|要求|最终|汇总|第一|第二|周会|日报|meeting|weekly|update|team|user|group)$/iu;
const words=new Intl.Segmenter('zh',{granularity:'word'});

// Mine recurrent subject words across distinct visible titles. Never train
// on raw message bodies, identities, definitions from other users or old tags.
function recurringSubjects(topics:readonly string[],seeds:string[][]) {
  const occurrences=new Map<string,{label:string;indexes:number[];named:boolean}>();
  const distinct=new Set<string>();
  for(let i=0;i<topics.length;i++){
    const title=normalize(topics[i]!);
    const key=entityKey(title);
    if(distinct.has(key))continue;
    distinct.add(key);
    const seen=new Set<string>();
    for(const {segment,isWordLike,index} of words.segment(title)){
      if(!isWordLike || !/^(?:\p{Script=Han}{2,8}|[a-zA-Z]{3,16})$/u.test(segment) || common.test(segment)||incidentalSubject(segment))continue;
      const value=segment.toLowerCase();
      if(seen.has(value))continue;
      seen.add(value);
      const group=occurrences.get(value)??{label:segment,indexes:[],named:false};
      // Frequency alone can surface verbs, names and anonymized placeholders.
      // Require an explicit subject marker for a new domain label.
      if(/^\s*(?:行业|产业|领域|学科|业务线|产品线|sector\b|industry\b)/iu.test(title.slice(index+segment.length)))group.named=true;
      group.indexes.push(i);
      occurrences.set(value,group);
    }
  }
  const result=new Map<string,string>();
  const groups=[...occurrences.values()].filter(g=>g.indexes.length>=3 && g.indexes.length<=Math.max(12,distinct.size*.08))
    .sort((a,b)=>b.indexes.length-a.indexes.length || byName(a.label,b.label));
  let newAreas=0;
  for(const {label,indexes,named} of groups){
    const missing=indexes.filter(i=>seeds[i]![0]===unclassified&&!result.has(entityKey(topics[i]!)));
    if(!missing.length)continue;
    const known=indexes.filter(i=>seeds[i]![0]!==unclassified);
    const majority=tagCounts(known.map(i=>seeds[i]!))[0];
    if(majority && majority.count>=3 && majority.count>=known.length*.75) {
      for(const i of missing)result.set(entityKey(topics[i]!),majority.label);
    } else if(named && newAreas<12 && missing.length>=3 && missing.length>=indexes.length*.5) {
      for(const i of missing)result.set(entityKey(topics[i]!),label);
      newAreas++;
    }
  }
  return result;
}

export function subjectTags(topics:readonly string[],seeds:string[][]) {
  if(topics.length<3 || seeds.every(row=>row[0]!==unclassified))return seeds;
  const subjects=recurringSubjects(topics,seeds);
  return seeds.map((row,i)=>{
    const subject=row[0]===unclassified?subjects.get(entityKey(topics[i]!)):undefined;
    return subject?[subject]:row;
  });
}

// Only use the visible graph. A short name can inherit a subject from at
// least two independent records, never from a single meeting or another guess.
export function graphTags(topics:readonly string[],links:ReadonlyArray<readonly [number,number,unknown]>,excerpts?:ReadonlyMap<string,string>) {
  const tags=topics.map(topic=>domainTags(topic,excerpts?.get(topic)));
  const fallback=subjectTags(topics,tags);
  const sources=new Map<number, Set<string>>();
  for (const [topic,source] of links) {
    const labels=tags[topic]!;
    if (labels[0]===unclassified) continue;
    const seen=sources.get(source)??new Set<string>();
    for (const label of labels) seen.add(label);
    sources.set(source,seen);
  }
  const votes=new Map<number,Map<string,number>>();
  const totals=new Map<number,Set<number>>();
  for (const [topic,source] of links) {
    if (tags[topic]![0]!==unclassified) continue;
    const labels=sources.get(source);
    if (!labels || labels.size>3) continue;
    const seen=totals.get(topic)??new Set<number>();
    if(seen.has(source))continue;
    seen.add(source);
    totals.set(topic,seen);
    const counts=votes.get(topic)??new Map<string,number>();
    for (const label of labels) counts.set(label,(counts.get(label)??0)+1);
    votes.set(topic,counts);
  }
  for (const [topic,counts] of votes) {
    const matches=[...counts].filter(([,n])=>n>=2 && n*2>totals.get(topic)!.size)
      .sort(([a,x],[b,y])=>y-x || byName(a,b));
    if (matches.length) tags[topic]=matches.slice(0,2).map(([name])=>name);
  }
  return tags.map((row,index)=>row[0]===unclassified?fallback[index]!:row);
}
