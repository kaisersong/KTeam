import {useId} from 'react';
import './voice-presence.css';

export type VoicePhase='idle'|'connecting'|'listening'|'hearing'|'thinking'|'speaking'|'muted'|'error';

export function VoicePresence({phase,level=0}:{phase:VoicePhase;level?:number}){
 const id=useId();
 const volume=Number.isFinite(level)?Math.min(1,Math.max(0,level)):0;
 const talking=phase==='speaking',responding=talking||phase==='hearing';
 return <svg className="voice-presence" data-phase={phase} width="46" height="46" viewBox="0 0 46 46"
  aria-hidden="true" focusable="false">
  <defs>
   <radialGradient id={id+'-light'}>
    <stop offset=".45" stopColor="currentColor" stopOpacity=".34"/>
    <stop offset="1" stopColor="currentColor" stopOpacity="0"/>
   </radialGradient>
   <linearGradient id={id+'-shell'} x1=".18" y1="0" x2=".75" y2="1">
    <stop stopColor="#fcfcd8"/><stop offset=".46" stopColor="#e2eacb"/><stop offset="1" stopColor="#b5d49d"/>
   </linearGradient>
   <linearGradient id={id+'-face'} x2=".32" y2="1">
    <stop stopColor="#405c50"/><stop offset=".55" stopColor="#26372f"/><stop offset="1" stopColor="#162e29"/>
   </linearGradient>
  </defs>
  <circle cx="23" cy="23" r="23" fill={'url(#'+id+'-light)'}/>
  <g className="vp-signal" fill="none" stroke="currentColor" strokeLinecap="round"
   style={responding?{transform:'scale('+(0.89+volume*.11)+')',opacity:.55+volume*.45}:undefined}>
   <circle className="vp-orbit" cx="23" cy="23" r="21" strokeWidth="1.6" strokeDasharray="24 42"/>
   {responding&&<path className="vp-echo" strokeWidth="1.3" d="M5.6 16a19 19 0 0 0 0 14m34.8 0a19 19 0 0 0 0-14"/>}
  </g>
  <g className="vp-pose">
   <g className="vp-body">
    <path fill={'url(#'+id+'-shell)'} stroke="#638a52" strokeOpacity=".34" strokeWidth=".6"
     d="M8.6 21Q9 16.4 14 14l1.9-4.7q.6-1.4 1.7-.4l2.3 3L22.4 6q.9-2.1 2.1-.1l2.8 6.4 2.6-3.2q1.1-.9 1.8.7l2.1 6Q37 17.2 37.5 21C42 34 35.3 40.6 23 40.6S4 34.2 8.6 21Z"/>
    <path fill="none" stroke="white" strokeOpacity=".72" strokeWidth="1.3" strokeLinecap="round" d="M11.2 20q.9-2.3 3.2-3.5"/>
    <g className="vp-gaze">
     <path fill={'url(#'+id+'-face)'} d="M11 24.5C11 18 18 17.5 23 20C28 17.5 35 18 35 24.5V28C35 33.5 30 36.6 23 36.6S11 33.5 11 28Z"/>
     <g className="vp-eyes" fill="#fffef0">
      <rect x="16.5" y="23" width="4.2" height="8" rx="2.1"/>
      <rect x="25.3" y="23" width="4.2" height="8" rx="2.1"/>
     </g>
     {talking&&<ellipse className="vp-mouth" cx="23" cy="32" rx="1.65" ry="1.45" fill="#e6ffde"/>}
    </g>
   </g>
  </g>
 </svg>;
}
