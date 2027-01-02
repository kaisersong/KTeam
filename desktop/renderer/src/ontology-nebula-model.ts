export type Person={owner?:boolean;sent:number;received:number;meetings:number;weight:number;alias?:string};
export type NebulaGraph = {
  nodes: Array<{id:string; label:string; kind:'topic'|'message'|'meeting'|'tag'|'document'|'person'; time?:number; count?:number;tags?:string[];storedTerm?:string;origin?:string;person?:Person}>;
  edges: Array<{from:string; to:string; relation:string}>;
};
export type Kind = NebulaGraph['nodes'][number]['kind'];
export type Star = NebulaGraph['nodes'][number] & {
  key:string;
  sourceId?:string;
  sourceKey?:string;
  links:Map<Star,Set<string>>;
};
export type Place = {star:Star; x:number; y:number; z:number; size:number; level:number};
export type Scene = {
  points:Place[];
  lines:Array<[number,number]>;
  center?:Star;
};

export const kinds = ['topic','message','meeting','document','tag','person'] as const;
export const names = {topic:'主题',message:'群消息',meeting:'会议',tag:'领域标签',document:'文档',person:'协作人'};
export const colors = {topic:'#55f3d6',message:'#78adff',meeting:'#ffbc74',tag:'#cbb2ff',document:'#f3aac7',person:'#99cfff'};
const relations = new Map(Object.entries({
  mentions:'提及', defines:'定义', discusses:'讨论',
  commitment_hint:'承诺线索', decision_hint:'决策线索', auto_tag:'自动归类',
  collaborator:'协作关系',reply_in:'回复我',reply_out:'我回复',mention_in:'提及我',mention_out:'我提及',calendar:'共同日程',
}));
export const describe = (keys:Set<string>) => [...keys].map(k=>relations.get(k) ?? k).join('、');
const normalize = (s:string) => s.normalize('NFKC').toLowerCase().replace(/\s+/g,'');

export function indexGraph(graph:NebulaGraph) {
  const byId=new Map<string,Star>();
  const counts={topic:0,message:0,meeting:0,tag:0,document:0,person:0};
  for (const node of graph.nodes) {
    if (!node.id || byId.has(node.id) || !kinds.includes(node.kind)) continue;
    byId.set(node.id,{...node, key:normalize(node.label),sourceId:undefined,sourceKey:undefined,links:new Map()});
    counts[node.kind]++;
  }
  let total=0;
  for (const edge of graph.edges) {
    const a=byId.get(edge.from), b=byId.get(edge.to);
    if (!a||!b||!edge.relation.trim())continue;
    if(a.kind==='person'){
      if(!a.person||!(a.person.owner
        ? b.person&&!b.person.owner&&edge.relation==='collaborator'
        : b.kind==='meeting'&&edge.relation==='calendar'||b.kind==='message'&&/^(reply|mention)_(in|out)$/.test(edge.relation)))continue;
    }else if (a.kind!=='topic'||b.kind==='topic'||b.kind==='person'||(b.kind==='tag')!==(edge.relation==='auto_tag'))continue;
    const keys=a.links.get(b) ?? new Set<string>();
    if (keys.has(edge.relation)) continue;
    keys.add(edge.relation);
    a.links.set(b,keys);
    b.links.set(a,keys);
    total++;
  }
  const stars=[...byId.values()].sort((a,b)=>b.links.size-a.links.size);
  return {stars,counts,total};
}

// Keep candidates in graph order. A previous exact hit can become a partial
// hit when the query grows, so the ranked results cannot be reused directly.
export function createGraphSearch(stars:Star[]) {
  let previous='', candidates=stars;
  return (query:string)=>{
    const key=normalize(query);
    if(!key) return stars;
    const ordered:Star[]=[];
    const result=matchGraph(previous && key.startsWith(previous) ? candidates : stars,key,ordered);
    previous=key;
    candidates=ordered;
    return result;
  };
}

export function searchGraph(stars:Star[], query:string) {
  return matchGraph(stars,normalize(query));
}

function matchGraph(stars:Star[], key:string, ordered?:Star[]) {
  if (!key) return stars;
  const exact:Star[]=[], partial:Star[]=[];
  for (const node of stars) {
    if(node.origin){
      node.sourceId??=normalize(node.id);
      node.sourceKey??=normalize(node.origin+' · '+names[node.kind]+node.id);
    }
    if (node.key===key||node.origin&&node.sourceId===key) exact.push(node);
    else if (node.key.includes(key)||node.origin&&node.sourceKey?.includes(key)) partial.push(node);
    else continue;
    ordered?.push(node);
  }
  if(exact.length>1){
    const rank=(s:Star)=>s.origin&&s.sourceId===key?4:s.person?.owner?3:s.kind==='person'?2:s.kind==='topic'?1:0;
    exact.sort((a,b)=>rank(b)-rank(a)||(b.time??0)-(a.time??0));
  }
  return exact.concat(partial);
}

export function neighbors(center:Star) {
  const direct=[...center.links.keys()].sort((a,b)=>
    (center.person?.owner?(b.person?.weight??0)-(a.person?.weight??0):0)||
    Number(!!b.person?.owner)-Number(!!a.person?.owner)||(b.time ?? 0)-(a.time ?? 0) || b.links.size-a.links.size);
  const shared=new Map<Star,number>();
  for (const source of direct) {
    if(source.person?.owner)continue;
    for (const node of source.links.keys()) {
      if(node===center||node.person?.owner||center.kind==='person'&&node.kind==='person')continue;
      if(center.kind==='topic'&&node.kind!=='topic')continue;
      shared.set(node,(shared.get(node) ?? 0)+1);
    }
  }
  const indirect=[...shared.keys()].sort((a,b)=>shared.get(b)!-shared.get(a)! || b.links.size-a.links.size);
  return {center,direct,indirect,shared};
}

const turn = Math.PI*(3-Math.sqrt(5));
function scene(points:Place[],center?:Star):Scene {
  points.sort((a,b)=>a.level-b.level || b.size-a.size);
  const indexes=new Map(points.map(({star},i)=>[star,i]));
  const lines:Scene['lines']=[];
  points.forEach(({star},i)=>{
    if (star.kind!=='topic'&&star.kind!=='person') return;
    for (const source of star.links.keys()) {
      if(source.person?.owner)continue;
      const j=indexes.get(source);
      if (j!==undefined) lines.push([i,j]);
    }
  });
  return {points,lines,center};
}

// Keep hubs apart. A shared record can pull a smaller topic towards a hub,
// but only the supplied topic-to-record links are ever drawn.
export function overview(stars:Star[],enabled:ReadonlySet<Kind>):Scene {
  const topics=stars.filter(s=>s.kind==='topic');
  const records=stars.filter(s=>s.kind!=='topic'&&s.kind!=='person'&&[...s.links.keys()].some(t=>t.kind==='topic'));
  const hubs=new Map<Star,Place>();
  const bridge=new Map<Star,Place>();
  const points:Place[]=[];
  let seed=753;
  const random=()=>((seed=Math.imul(seed,1664525)+1013904223)>>>0)/4294967296;
  const orbitCounts=new Map<Place,number>();
  function place(star:Star,i:number,total:number,anchor?:Place) {
    const topic=star.kind==='topic';
    const index=anchor && !topic ? orbitCounts.get(anchor) ?? 0 : i;
    if (anchor && !topic) orbitCounts.set(anchor,index+1);
    const level=topic ? i : anchor ? Math.max(index,anchor.level) : Math.sqrt(i);
    const sparse=stars.length<=24;
    const fewHubs=topic && total>1 && total<5;
    let radius=0;
    if (anchor) radius=(sparse ? topics.length===1 ? .52 : .19 : .095)+.18*Math.sqrt(random());
    else if (fewHubs) radius=.56;
    else if (i>0) radius=topic && i<32 ? .25+.7*Math.sqrt((i%14)/Math.min(total,14)) : .1+.91*Math.sqrt(random());
    const a=fewHubs ? i*2*Math.PI/total+.25 : index*turn+.34*random()+(anchor?i*.44:.8);
    const height=(random()+random()-1)*(radius===0 ? 0 : anchor ? .12 : .3);
    const p={
      star,level,x:(anchor?.x??0)+radius*Math.cos(a),
      y:(anchor?.y??0)+height,z:(anchor?.z??0)+radius*Math.sin(a),
      size:topic ? (sparse?9:5)+Math.min(8,Math.log2(star.links.size+1)*1.14) :
        (star.kind==='meeting'?3.75:4.4)+Math.min(1.5,.37*star.links.size),
    };
    if (enabled.has(star.kind)) points.push(p);
    return p;
  }
  topics.forEach((star,i)=>{
    let near:Place|undefined;
    for (const source of star.links.keys()) {
      const hub=hubs.get(source);
      if (hub && (!near || hub.star.links.size>near.star.links.size)) near=hub;
    }
    const p=place(star,i,topics.length,i>=32 ? near : undefined);
    for (const source of star.links.keys()) {
      if (!hubs.has(source)) hubs.set(source,p);
      else if (!bridge.has(source)) bridge.set(source,p);
    }
  });
  const pairs=new Set<string>();
  let shown=0;
  records.forEach((star,i)=>{
    if (!enabled.has(star.kind)) return;
    const first=hubs.get(star), second=bridge.get(star);
    const p=place(star,i,records.length,first);
    if (first && second) {
      const pair=first.level+'-'+second.level;
      if (!pairs.has(pair)) {
        pairs.add(pair);
        p.level=Math.min(p.level,second.level);
        p.x=(p.x+second.x)/2;
        p.y=(p.y+second.y)/2;
        p.z=(p.z+second.z)/2;
      }
    }
    if (!enabled.has('topic')) p.level=Math.min(p.level,Math.sqrt(shown++));
  });
  return scene(points);
}

// The first rings show the strongest direct ties. Large shared events carry
// less weight than small ones. Rotation never displaces the signed-in owner.
export function collaborationScene(owner:Star,peers:Star[]):Scene{
  const points:Place[]=[{star:owner,x:0,y:0,z:0,size:17,level:-1}];
  // Make both kinds discoverable on first view, without giving large
  // distribution lists priority over direct exchanges.
  const direct=peers.filter(s=>s.person!.sent+s.person!.received>0);
  const calendar=peers.filter(s=>!s.person!.sent&&!s.person!.received);
  const ordered=new Set([...direct.slice(0,5),...calendar.slice(0,2),...direct.slice(5,13),...calendar.slice(2,5),...peers]);
  [...ordered].forEach((star,i)=>{
    const small=peers.length<=8,first=i<7,second=i<18;
    const n=small?peers.length:first?7:11;
    const a=first||second?(first?i:i-7)*2*Math.PI/n+(first?.53:.25):turn*i;
    const r=small?.73:first?.53:second?.88:.64+.46*((i*37)%127)/127;
    points.push({star,x:r*Math.cos(a),z:r*Math.sin(a),y:.14*Math.sin(a*2.2+i*.18),
      level:first?i*.37:3+(i-7)*.83,size:first?8.6:second?6:4.4});
  });
  return scene(points,owner);
}

export function focusScene({center,direct,indirect}:ReturnType<typeof neighbors>):Scene {
  const points:Place[]=[{star:center,x:0,y:0,z:0,size:14,level:-1}];
  // Reveal a connecting record alongside each two-hop neighbor, even if
  // that record would be much further down the chronological list.
  const via=new Map<Star,Star>();
  const rank=new Map(direct.map((node,i)=>[node,i/1.8]));
  for (const node of direct) {
    for (const other of node.links.keys()) if (!via.has(other)) via.set(other,node);
  }
  indirect.forEach((node,i)=>{
    const source=via.get(node)!;
    rank.set(source,Math.min(rank.get(source)!,i));
  });
  const angles=new Map<Star,number>();
  direct.forEach((star,i)=>{
    const a=(direct.length<15 ? i*2*Math.PI/direct.length : turn*i)+.45;
    const r=(indirect.length ? .51 : .76)*(direct.length<15?1:.87+.31*Math.sin(i*4.11));
    angles.set(star,a);
    points.push({star,x:r*Math.cos(a),y:.11*Math.sin(a*2.5),z:r*Math.sin(a),
      size:star.person?.owner?11:star.kind==='topic'||star.person?8:5.5,level:rank.get(star)!});
  });
  indirect.forEach((star,i)=>{
    const a=direct.length<4 ? i*turn : angles.get(via.get(star)!)!+.43*Math.sin(i*2.7);
    const r=.93+.11*Math.sin(i*2.37);
    points.push({star,x:r*Math.cos(a),y:.14*Math.sin(a*2.5),z:r*Math.sin(a),
      size:star.kind==='topic'?8:5.5,level:i});
  });
  return scene(points,center);
}
