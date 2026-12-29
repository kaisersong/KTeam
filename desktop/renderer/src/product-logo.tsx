import {createElement,type ComponentPropsWithoutRef} from 'react';
import {Box,Cpu,Mail,Monitor,Plug,Server} from 'lucide-react';
import {productMark,providerMark,type ProductValue} from './product-identity';

const fallbackIcons={model:Box,provider:Server,connector:Plug,local:Monitor,mail:Mail,decision:Cpu};
type LogoProps={product?:ProductValue;provider?:ProductValue;kind?:keyof typeof fallbackIcons;size?:number};

export function ProductLogo({product,provider,kind=provider?'provider':'model',size=18}:LogoProps){
 const mark=productMark(product)??providerMark(provider);
 const Fallback=fallbackIcons[kind==='provider'&&typeof provider==='object'&&provider?.local?'local':kind];
 if(!mark)return <Fallback className="product-logo product-generic" aria-hidden="true" size={size}/>;
 if(!mark.src)return <span aria-hidden="true" className="product-logo product-initial" data-product={mark.brand}
   style={{width:size,height:size,fontSize:Math.round(size*.72)}}/>;
 return <img className={'product-logo'+(mark.mono?' product-mono':'')} data-product={mark.brand}
   width={size} height={size} src={mark.src} alt="" aria-hidden="true" draggable={false}/>;
}

// Chromium clones the chosen option into selectedcontent. Keep native keyboard,
// form, disabled and controlled-value behavior with one source for the label.
export function ProductSelect({className='',children,onKeyDown,...props}:ComponentPropsWithoutRef<'select'>){
 return <select {...props} className={('product-select '+className).trim()} onKeyDown={event=>{
  // Escape dismisses the open picker first. Leave its native default action intact.
  if((event.key==='Escape'||event.key==='Tab')&&event.currentTarget.matches(':open'))event.stopPropagation();
  onKeyDown?.(event);
 }}>
  <button type="button" className="product-current">{createElement('selectedcontent')}</button>
  {children}
 </select>;
}

export function DiscoveredModels({models}:{models:readonly string[]}){
 return <>{models.map((model,i)=><span className="product-discovered" key={i}>
  <ProductLogo product={model} size={15}/>{model}
 </span>)}</>;
}
