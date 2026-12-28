import {colors,kinds,type Scene,type Star} from './ontology-nebula-model.js';

type Context = CanvasRenderingContext2D;
interface Spot {x:number; y:number; r:number; depth:number; visible:boolean; focus:number}
interface Label {x:number; y:number; width:number; index:number}
export interface View {yaw:number; pitch:number; zoom:number; dx:number; dy:number}
export const initialView = (focused:boolean):View => ({yaw:0,pitch:focused?1.03:.64,zoom:1,dx:0,dy:0});

function texture(size:number,draw:(ctx:Context)=>void) {
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=size;
  draw(canvas.getContext('2d')!);
  return canvas;
}

function light(color:string) {
  return texture(256,ctx=>{
    const halo=ctx.createRadialGradient(128,128,0,128,128,128);
    halo.addColorStop(0,color+'c5');
    halo.addColorStop(.23,color+'61');
    halo.addColorStop(.56,color+'19');
    halo.addColorStop(1,color+'00');
    ctx.fillStyle=halo;
    ctx.fillRect(0,0,256,256);
    const orb=ctx.createRadialGradient(116,114,1,128,128,31);
    orb.addColorStop(0,'#ffffff');
    orb.addColorStop(.32,color);
    orb.addColorStop(.76,color);
    orb.addColorStop(1,'#f4ffff');
    ctx.fillStyle=orb;
    dot(ctx,128,128,31);
    const shade=ctx.createLinearGradient(109,100,148,150);
    shade.addColorStop(0,'#ffffff36');
    shade.addColorStop(.85,'#000c363c');
    shade.addColorStop(1,'#0b2e5100');
    ctx.fillStyle=shade;
    dot(ctx,128,128,30);
  });
}

function dot(ctx:Context,x:number,y:number,r:number) {
  ctx.beginPath();
  ctx.arc(x,y,r,0,Math.PI*2);
  ctx.fill();
}

// Decorative dust is rendered once per mount and never participates in picking.
function dust() {
  let seed=6491;
  const random=()=>((seed=Math.imul(seed,1664525)+1013904223)>>>0)/4294967296;
  const n=768;
  return texture(n,ctx=>{
    const cloud=ctx.createImageData(n,n);
    const noise=new Float32Array(n*n);
    for (let step=128;step>=2;step/=2) {
      const stride=n/step+1;
      const grid=Float32Array.from({length:stride*stride},()=>random()-.5);
      const weight=Math.pow(step/128,.58);
      for (let y=0;y<n;y++) {
        const row=Math.floor(y/step)*stride;
        const v=(y%step)/step;
        for (let x=0;x<n;x++) {
          const k=row+Math.floor(x/step),u=(x%step)/step;
          const top=(1-u)*grid[k]!+u*grid[k+1]!;
          const bottom=(1-u)*grid[k+stride]!+u*grid[k+stride+1]!;
          noise[y*n+x]=noise[y*n+x]!+((1-v)*top+v*bottom)*weight;
        }
      }
    }
    for (let i=0;i<noise.length;i++) {
      const x=(i%n)/n-.5, y=Math.floor(i/n)/n-.5;
      const value=noise[i]!;
      const distance=y+x*.28+.12*Math.sin(10*x)+value*.24;
      const mist=Math.exp(-Math.abs(distance)*17)+.28*Math.exp(-Math.abs(distance+.27)*24);
      const fade=Math.max(0,1-3.9*(x*x+y*y));
      cloud.data[i*4]=34;
      cloud.data[i*4+1]=167+76*Math.sin(13*x+value);
      cloud.data[i*4+2]=248;
      cloud.data[i*4+3]=mist*fade*(50+72*Math.abs(value));
    }
    ctx.putImageData(cloud,0,0);
    for (let i=0;i<3600;i++) {
      const x=random()*n,y=random()*n;
      ctx.globalAlpha=.15+random()*.52;
      ctx.fillStyle=i%2?'#befcff':'#88b6ff';
      dot(ctx,x,y,i%56===0 ? .86 : random()*.48);
    }
  });
}

export function painter(canvas:HTMLCanvasElement) {
  const ctx=canvas.getContext('2d')!;
  const haze=dust();
  const sprites=new Map(kinds.map(kind=>[kind,light(colors[kind])]));
  const self=light('#59ffe3'),calendar=light('#c4afff');
  let width=0,height=0;
  let spots:Spot[]=[];
  let labels:Label[]=[];
  let visible:number[]=[];
  let scene:Scene={points:[],lines:[]};

  function resize() {
    const dpr=Math.min(2,window.devicePixelRatio||1);
    width=canvas.clientWidth;
    height=canvas.clientHeight;
    canvas.width=Math.round(width*dpr);
    canvas.height=Math.round(height*dpr);
    ctx.setTransform(dpr,0,0,dpr,0,0);
  }
  function pick(x:number,y:number,touch=false) {
    const label=labels.find(l=>Math.abs(y-l.y)<12 && x>=l.x-4 && x<=l.x+l.width+4);
    if (label) return scene.points[label.index]!.star;
    let match:Star|undefined, best=Infinity;
    for (const i of visible) {
      const p=spots[i]!;
      const d=Math.hypot(x-p.x,y-p.y)-p.r;
      if (d<(touch?13:5) && d<best) { best=d; match=scene.points[i]!.star; }
    }
    return match;
  }

  function draw(next:Scene,view:View,hover?:Star,progress=1) {
    if (width<=0 || height<=0) return;
    if (next!==scene) {
      scene=next;
      spots=scene.points.map(()=>({x:0,y:0,r:0,depth:0,visible:false,focus:0}));
    }
    const {points,lines,center}=scene;
    const mobile=width<600;
    const {yaw,pitch,zoom,dx,dy}=view;
    const cx=width*.5+dx, cy=height*.5+dy;
    const scale=Math.min(width*.43,height*(center ? .435 : .555))*zoom*(.82+.18*progress);
    const spread=center?.person?.owner?Math.min(1.68,Math.max(1,width/height*.85)):1;
    const cos=Math.cos(yaw),sin=Math.sin(yaw),slope=Math.sin(pitch),lift=Math.cos(pitch);
    const roll=mobile ? .77 : -.245, a=Math.cos(roll),b=Math.sin(roll);
    ctx.clearRect(0,0,width,height);
    ctx.save();
    ctx.translate(width/2,height/2);
    ctx.rotate(roll);
    const hazeSize=Math.max(width*1.18,height*1.32);
    ctx.globalAlpha=.82;
    ctx.drawImage(haze,-hazeSize/2,-hazeSize*.42,hazeSize,hazeSize*.84);
    ctx.restore();

    // Separate the bright foreground from unresolved stars. The zoom level
    // expands both the number of clusters and the detail in each cluster.
    const detail=Math.max(8,Math.min(16,width*height/82000))*zoom**(1.4+.2*zoom);
    const cell=mobile ? 11 : 17;
    const cols=Math.ceil(width/cell)+1;
    const cells=new Set<number>();
    visible=[];
    let hoverIndex=-1;
    for (let i=0;i<points.length;i++) {
      const {x,y,z,size,star,level}=points[i]!;
      const p=spots[i]!;
      const u=cos*x+sin*z, v=cos*z-sin*x;
      const h=y*lift+v*slope;
      const depth=1/(1-(v*lift-y*slope)*.27);
      p.x=cx+(u*a-h*b)*scale*depth*spread;
      p.y=cy+(u*b+h*a)*scale*depth;
      p.depth=depth;
      p.focus=level<0 ? 1 : Math.max(0,Math.min(1,1.38-level/detail));
      p.visible=false;
      if (p.x<0 || p.y<0 || p.x>width || p.y>height) continue;
      if (!p.focus) {
        ctx.globalAlpha=progress*(mobile ? .14 : .23);
        ctx.fillStyle=colors[star.kind];
        ctx.fillRect(p.x,p.y,depth*.94,depth*.94);
        continue;
      }
      const key=Math.floor(p.x/cell)+cols*Math.floor(p.y/cell);
      if (cells.has(key)) continue;
      p.r=Math.max(1,size*depth*Math.pow(zoom,.12)*(mobile ? .74 : 1)*(.37+.63*p.focus));
      p.visible=true;
      cells.add(key);
      visible.push(i);
      if (star===hover) hoverIndex=i;
    }
    const active=hoverIndex>=0 ? hover : undefined;
    function curve(i:number,j:number) {
      const from=spots[i]!,to=spots[j]!;
      const bend=((i+j)%2 ? 1 : -1)*.26;
      ctx.moveTo(from.x,from.y);
      ctx.quadraticCurveTo((from.x+to.x)/2+(to.y-from.y)*bend,
        (from.y+to.y)/2-(to.x-from.x)*bend,to.x,to.y);
    }
    for (const kind of kinds) {
      if(kind==='topic')continue;
      // A classification is a browsing aid, not a source or a decision.
      if(kind==='tag')ctx.setLineDash([4,4]);
      ctx.strokeStyle=colors[kind];
      ctx.lineWidth=kind==='tag'?1.35:center ? 1 : .86;
      ctx.globalAlpha=(active ? .16 : center ? .48 : .43)*progress;
      ctx.beginPath();
      for (const [i,j] of lines) {
        if (!spots[i]!.visible || !spots[j]!.visible || points[j]!.star.kind!==kind) continue;
        curve(i,j);
      }
      ctx.stroke();
      if(kind==='tag')ctx.setLineDash([]);
    }
    if (active) {
      ctx.globalAlpha=.78;
      ctx.strokeStyle=colors[active.kind];
      ctx.lineWidth=1.2;
      ctx.beginPath();
      for (const [i,j] of lines) {
        if ((i===hoverIndex || j===hoverIndex) && spots[i]!.visible && spots[j]!.visible) curve(i,j);
      }
      ctx.stroke();
    }
    for (let k=visible.length-1;k>=0;k--) {
      const i=visible[k]!;
      const {star}=points[i]!;
      const p=spots[i]!;
      const strong=star===center || star===active;
      const r=p.r*(strong?1.22:1);
      const dim=active && !strong && !active.links.has(star);
      ctx.globalAlpha=progress*(dim ? .36 : strong ? 1 : Math.min(1,1.08*p.depth)*(.3+.7*p.focus));
      if (r>2.7 || strong) {
        const radius=4.2*r;
        const sprite=star.person?.owner?self:star.person&&!star.person.sent&&!star.person.received?calendar:sprites.get(star.kind)!;
        ctx.drawImage(sprite,p.x-radius,p.y-radius,radius*2,radius*2);
      } else {
        ctx.fillStyle=colors[star.kind];
        dot(ctx,p.x,p.y,r);
      }
      if (strong) {
        ctx.strokeStyle=star.person?.owner?colors.topic:colors[star.kind];
        ctx.lineWidth=1;
        ctx.beginPath();
        ctx.arc(p.x,p.y,r+7,0,2*Math.PI);
        ctx.stroke();
      }
    }

    ctx.globalAlpha=progress;
    const previous=labels.find(l=>l.index===hoverIndex);
    labels=[];
    const maxLabels=Math.max(5,Math.min(14,Math.floor(width*height/67000)));
    const hasTopics=points.some(p=>p.star.kind==='topic');
    const drawLabel=(i:number,priority=false)=>{
      const p=spots[i]!,{star}=points[i]!;
      if (!priority && !active && points[i]!.level>detail*.86) return;
      if (!priority && !active && !center && star.kind!=='topic' && star.kind!=='tag' && hasTopics && points.length>24) return;
      if (!priority && (star===active || star!==center&&active&&!active.links.has(star))) return;
      const letters=Array.from(star.label);
      const limit=mobile?9:15;
      const label=(letters.length>limit ? letters.slice(0,limit).join('')+'…' : star.label)+(star.person?.owner?' · 我':'');
      const bright=priority || star===center;
      ctx.font=(bright?'600 16px':mobile?'500 12px':center?'500 13px':'600 15px')+' -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
      const w=ctx.measureText(label).width;
      const gap=p.r+(bright?14:7);
      const options:Array<[number,number]>=[[p.x+gap,p.y],[p.x-gap-w,p.y],[p.x-w/2,p.y-gap-7],[p.x-w/2,p.y+gap+7]];
      if (priority && previous) options.unshift([previous.x,previous.y]);
      for (const [x,y] of options) {
        if (x<8 || y<15 || x+w>width-8 || y>height-15) continue;
        if (!center && !priority && height>290 && (y<(mobile?68:124) || y>height-78)) continue;
        if (!priority && i>0 && visible.some(j=>{
          const q=spots[j]!;
          return i!==j && q.r>5 && x<q.x+q.r+3 && x+w>q.x-q.r-3 && Math.abs(y-q.y)<q.r+8;
        })) continue;
        if (labels.some(l=>l.x+l.width+17>x && l.x<x+w+17 && Math.abs(l.y-y)<31)) continue;
        labels.push({x,y,width:w,index:i});
        ctx.textBaseline='middle';
        ctx.lineWidth=4;
        ctx.lineJoin='round';
        ctx.strokeStyle='#02101eb5';
        ctx.strokeText(label,x,y);
        ctx.fillStyle=bright?'#fff':star.kind==='topic'?'#dafff8':'#e8f1ff';
        ctx.fillText(label,x,y);
        break;
      }
    };
    if (hoverIndex>=0) drawLabel(hoverIndex,true);
    for (const i of visible) {
      if (labels.length>=maxLabels) break;
      drawLabel(i);
    }
  }
  return {draw,resize,pick};
}
