import type {Pack} from './ipPack'
import {peekDefaults,type Side} from './layout'
export function Peek({pack,side}:{pack:Pack,side:Side}){
 const {size,inset}=pack.layout?.[side]??peekDefaults
 const left=side==='peek-left'
 return <img className="edge-face" draggable={false} alt="" src={pack.images[side]||'/'+side+'.png'}
  style={{objectPosition:left?'left center':'right center',transformOrigin:left?'left center':'right center',transform:'translateX('+(left?-inset:inset)+'px) scale('+size/100+')'}}/>
}
