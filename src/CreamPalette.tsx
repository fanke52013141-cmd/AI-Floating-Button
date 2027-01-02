import {useEffect,useRef,useState} from 'react'
import './cream-palette.css'

export const tint=(hex:string)=>hex==='#edb845'?'#ffe19f':'color-mix(in srgb,'+hex+' 40%,white)'
export function PaletteIcon(){
 return <svg width="26" height="26" viewBox="0 0 28 28" aria-hidden="true">
  <path d="M14 2.8C6.8 2.8 2 8 2 14.3 2 21 7.7 25 13.2 25c3 0 4-1.8 2.9-4.1-1.1-2.4.2-4.3 3-4.3h2.2C29.6 16.6 25.7 2.8 14 2.8Z" fill="#fff5e3" stroke="#825e41" strokeWidth="1.55"/>
  {['#f5bf66','#eea9b3','#c1a8e3','#8fb9dc','#8bc9ab'].map((c,i)=><circle key={c} cx={[8,6.9,10.5,16,20.6][i]} cy={[18.2,12.6,8,7.3,11][i]} r="2.05" fill={c}/>)}
 </svg>
}

function toHsl(hex:string){
 const [r,g,b]=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255)
 const hi=Math.max(r,g,b),lo=Math.min(r,g,b),d=hi-lo,l=(hi+lo)/2
 const h=!d?0:hi===r?(g-b)/d:hi===g?(b-r)/d+2:(r-g)/d+4
 return [(h*60+360)%360,d?100*d/(1-Math.abs(2*l-1)):0,100*l]
}
function toHex([h,s,l]:number[]){
 const a=s/100*Math.min(l,100-l)
 return '#'+[0,8,4].map(n=>{
  const k=(n+h/30)%12
  return Math.round(255*(l-a*Math.max(-1,Math.min(k-3,9-k,1)))/100).toString(16).padStart(2,'0')
 }).join('')
}
const presets=['#edb845','#f19969','#db879c','#cc81b4','#ab91cf','#779ed4','#60b6ca','#70a991','#9fb564','#bb946e']
export function CreamPalette({current,choose,close}:{current:string,choose:(c:string)=>void,close:()=>void}){
 const ref=useRef<HTMLDivElement>(null)
 const [values,set]=useState(()=>toHsl(current))
 const [text,write]=useState(current.toUpperCase())
 const [h,s,l]=values,color=toHex(values)
 const valid=/^#?[a-f0-9]{6}$/i.test(text)
 function input(value:string){
  write(value)
  if(/^#?[a-f0-9]{6}$/i.test(value))set(toHsl(value.startsWith('#')?value:'#'+value))
 }
 useEffect(()=>{
  function outside(e:PointerEvent){
   if(!ref.current?.contains(e.target as Node)&&!(e.target as Element).closest('.palette-toggle'))close()
  }
  function escape(e:KeyboardEvent){if(e.key==='Escape'){e.stopPropagation();close()}}
  document.addEventListener('pointerdown',outside,true)
  document.addEventListener('keydown',escape,true)
  return ()=>{document.removeEventListener('pointerdown',outside,true);document.removeEventListener('keydown',escape,true)}
 },[close])
 const backgrounds=['linear-gradient(90deg,#efa5a3,#ffd88b,#d9e89d,#99dfbc,#96d8ef,#a6afea,#d2acea,#efa5a3)',
 'linear-gradient(90deg,hsl('+h+' 0% 88%),hsl('+h+' 100% 73%))',
 'linear-gradient(90deg,hsl('+h+' '+s+'% 64%),hsl('+h+' '+s+'% 80%),white)']
 return <div className="cream-box" ref={ref} role="dialog" aria-label="调色盘">
  <div className="cream-heading"><PaletteIcon/><b>奶油调色盘</b><button aria-label="关闭调色盘" onClick={close}>×</button></div>
  <div className="cream-samples">{presets.map(c=><button key={c} title={c} aria-label={'选色 '+c} aria-pressed={color===c} style={{background:tint(c)}} onClick={()=>input(c.toUpperCase())}/>)}</div>
  {['色相','浓度','明度'].map((label,i)=><label key={label}>{label}<input type="range" min="0" max={i===0?360:100} value={Math.round(values[i])} style={{background:backgrounds[i]}} onChange={e=>{
   const v=values.slice();v[i]=+e.target.value;set(v);write(toHex(v).toUpperCase())
  }}/></label>)}
  <div className="cream-bottom">
   <span title="主题预览" style={{background:tint(color)}}/>
   <input aria-label="主题色 HEX" aria-invalid={!valid} maxLength={7} value={text} onChange={e=>input(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&valid){choose(color);close()}}}/>
   <button disabled={!valid} style={{background:tint(color)}} onClick={()=>{choose(color);close()}}>应用</button>
  </div>
 </div>
}
