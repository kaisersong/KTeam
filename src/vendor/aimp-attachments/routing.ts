import {check,edges,formats,idOf,keys,routes,slots,type Edge,type Grid,type Route,type Slot} from "./contract.js";

// Send no bytes until everyone has independently agreed on the same plan.
// Probe only endpoints authorized by both peers. Never fall through an error
// other than an explicit "unreachable" decision from the transfer adapter.
export async function selectPaths(g:Grid,me:Slot,probe:(edge:Edge)=>Promise<boolean>){
  const selected:Edge[]=[];
  if(!formats(g,me).length)return selected;
  for(const to of slots.filter(s=>s!==me)){
    for(const route of routes){
      if(!g.routes.includes(route))continue;
      const edge={from:me,to,route};
      if(!await probe(edge))continue;
      selected.push(edge);
      if(g.mode==="auto")break;
    }
    check(selected.some(e=>e.to===to),"no_shared_route");
  }
  return selected;
}

// Verification covers each sender/recipient on the requested overlay and
// relay. A LAN may span only a subset of the participants. If one direction
// works there, report a missing return path without assuming a shared LAN
// between every pair. User-supplied originals never require reverse copies.
export function uncoveredPaths(g:Grid,paths?:Edge[]){
  if(g.mode!=="verify"||!paths)return [];
  const selected=new Set(paths.map(idOf));
  return edges(g).filter(e=>!selected.has(idOf(e))&&(e.route!=="lan"||
    selected.has(idOf({from:e.to,to:e.from,route:e.route}))));
}

export function agreePaths(g:Grid,decisions:Partial<Record<Slot,Edge[]>>,me:Slot,permitted:Route[],hasCard:(edge:Edge)=>boolean){
  const all=edges(g),selected=new Set<string>();
  for(const s of slots){
    const choices=decisions[s];
    check(Array.isArray(choices)&&choices.length<=6,"invalid_route_plan");
    for(const e of choices){
      check(keys(e,"from,route,to")&&e.from===s&&slots.includes(e.to)&&routes.includes(e.route)&&
        all.some(item=>item.from===s&&item.to===e.to&&item.route===e.route)&&!selected.has(idOf(e)),"invalid_route_plan");
      if(e.from===me||e.to===me)check(permitted.includes(e.route)&&hasCard(e),"unauthorized_route");
      selected.add(idOf(e));
    }
    for(const to of slots.filter(to=>s!==to&&formats(g,s).length)){
      const n=choices.filter(e=>e.to===to).length;
      check(n>0&&(g.mode==="verify"||n===1),"invalid_route_count");
    }
  }
  const plan=all.filter(e=>selected.has(idOf(e)));
  if(g.mode==="verify")check(g.routes.every(route=>plan.some(e=>e.route===route)),"requested_route_unavailable");
  return plan;
}
