import type {Scene,Star} from './ontology-nebula-model.js';
import {initialView,painter} from './ontology-nebula-paint.js';

type Options={
  select:(star?:Star)=>void;
  setPercent:(percent:number)=>void;
  setPlaying:(value:boolean)=>void;
};
type Point={x:number;y:number};
const clamp=(n:number,min:number,max:number)=>Math.min(max,Math.max(min,n));

export function controls(canvas:HTMLCanvasElement,{select,setPercent,setPlaying}:Options) {
  const paint=painter(canvas);
  let scene:Scene={points:[],lines:[]}, view=initialView(false);
  let playing=false,hover:Star|undefined;
  let previous=view;
  let frame=0, last=0, start=-300;
  const motion=window.matchMedia('(prefers-reduced-motion: reduce)');
  const pointers=new Map<number,Point>();
  let down:Point|undefined,dragging=false;

  function schedule() {
    if (!frame && !document.hidden) frame=requestAnimationFrame(tick);
  }
  function tick(now:number) {
    frame=0;
    const spin=playing && !hover && !pointers.size && scene.points.length>1;
    const animating=now-start<300 && !motion.matches;
    if (spin) schedule();
    if (spin && !animating && now-last<32) return;
    if (spin) view.yaw+=Math.min(70,now-last)*.000065;
    last=now;
    const progress=animating ? 1-Math.pow(1-Math.max(0,now-start)/300,3) : 1;
    paint.draw(scene,view,hover,progress);
    if (animating) schedule();
  }
  function play(value:boolean) {
    playing=value;
    setPlaying(value);
    schedule();
  }
  function highlight(star?:Star) {
    if (star===hover) return;
    hover=star;
    canvas.style.cursor=star?'pointer':'';
    schedule();
  }
  function change(next:Scene) {
    const focusChanged=scene.center!==next.center;
    if (!scene.center && next.center) previous=view;
    scene=next;
    if (focusChanged) {
      view=next.center ? initialView(true) : previous;
      setPercent(Math.round(view.zoom*100));
      if (next.center) play(false);
      start=performance.now();
    }
    highlight();
    schedule();
  }
  function reset() {
    view=initialView(!!scene.center);
    setPercent(100);
    highlight();
    schedule();
  }
  function zoom(factor:number,x=canvas.clientWidth/2,y=canvas.clientHeight/2) {
    const value=clamp(view.zoom*factor,.45,8), ratio=value/view.zoom;
    // Keep the point under the cursor stationary while zooming in.
    const bound=Math.max(0,value-1)*.55;
    view.dx=clamp(view.dx*ratio+(x-canvas.clientWidth/2)*(1-ratio),-bound*canvas.clientWidth,bound*canvas.clientWidth);
    view.dy=clamp(view.dy*ratio+(y-canvas.clientHeight/2)*(1-ratio),-bound*canvas.clientHeight,bound*canvas.clientHeight);
    view.zoom=value;
    setPercent(Math.round(value*100));
    highlight();
    schedule();
  }
  function rotate(x:number,y:number) {
    view.yaw+=x;
    view.pitch=clamp(view.pitch+y,-1.55,1.55);
    if (playing) play(false);
    highlight();
    schedule();
  }
  function keydown(e:KeyboardEvent) {
    if (e.altKey || e.metaKey || e.ctrlKey) return;
    switch (e.key) {
      case 'ArrowLeft': rotate(-.13,0); break;
      case 'ArrowRight': rotate(.13,0); break;
      case 'ArrowUp': rotate(0,.13); break;
      case 'ArrowDown': rotate(0,-.13); break;
      case '+': case '=': zoom(1.25); break;
      case '-': zoom(.8); break;
      case '0': reset(); break;
      case ' ': play(!playing); break;
      case 'Enter': select(hover ?? scene.points[0]?.star); break;
      default:return;
    }
    e.preventDefault();
    e.stopPropagation();
  }
  function local(e:MouseEvent) {
    const rect=canvas.getBoundingClientRect();
    return {x:e.clientX-rect.left,y:e.clientY-rect.top};
  }
  function wheel(e:WheelEvent) {
    e.preventDefault();
    const {x,y}=local(e);
    zoom(Math.exp(-clamp(e.deltaY*(e.deltaMode ? .04 : e.ctrlKey ? .009 : .0017),-.5,.5)),x,y);
  }
  function pointerDown(e:PointerEvent) {
    if (e.button!==0) return;
    canvas.setPointerCapture(e.pointerId);
    const point=local(e);
    pointers.set(e.pointerId,point);
    dragging=pointers.size>1;
    down=point;
  }
  function pointerMove(e:PointerEvent) {
    const point=local(e),prev=pointers.get(e.pointerId);
    if (!prev) {
      if (!pointers.size && e.pointerType!=='touch') highlight(paint.pick(point.x,point.y));
      return;
    }
    if (!dragging && down && Math.hypot(point.x-down.x,point.y-down.y)<4) return;
    dragging=true;
    pointers.set(e.pointerId,point);
    const other=[...pointers.values()].find(p=>p!==point);
    if (other) {
      const from=Math.hypot(other.x-prev.x,other.y-prev.y);
      if (from>2) zoom(Math.hypot(other.x-point.x,other.y-point.y)/from,(point.x+other.x)/2,(point.y+other.y)/2);
    } else rotate((point.x-prev.x)*.007,(point.y-prev.y)*.006);
    canvas.style.cursor='grabbing';
  }
  function pointerUp(e:PointerEvent) {
    if (!pointers.delete(e.pointerId)) return;
    if (!dragging && e.type==='pointerup') {
      const p=local(e);
      select(paint.pick(p.x,p.y,e.pointerType==='touch'));
    }
    canvas.style.cursor=hover?'pointer':'';
    schedule();
  }
  const leave=()=>highlight();
  const resize=()=>{ paint.resize(); schedule(); };
  const observe=new ResizeObserver(resize);
  const preference=()=>{ if (motion.matches) play(false); };
  const events=new AbortController();
  const options={signal:events.signal};
  motion.addEventListener('change',preference,options);
  document.addEventListener('visibilitychange',schedule,options);
  canvas.addEventListener('wheel',wheel,{passive:false,...options});
  canvas.addEventListener('keydown',keydown,options);
  canvas.addEventListener('pointerdown',pointerDown,options);
  canvas.addEventListener('pointermove',pointerMove,options);
  canvas.addEventListener('pointerleave',leave,options);
  canvas.addEventListener('pointerup',pointerUp,options);
  canvas.addEventListener('pointercancel',pointerUp,options);
  canvas.addEventListener('lostpointercapture',pointerUp,options);
  observe.observe(canvas);
  resize();
  play(!motion.matches);
  return {change,zoom,reset,play,dispose(){
    events.abort();
    observe.disconnect();
    cancelAnimationFrame(frame);
  }};
}
