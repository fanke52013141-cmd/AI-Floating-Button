import {CreamPalette,PaletteIcon,tint} from './CreamPalette'
import {useState,useEffect} from 'react'
import './theme.css'

const key='float.appearance.accent'
const colors={'奶油黄':'#edb845','莓果粉':'#db879c','鼠尾草绿':'#70a991','雾蓝':'#779ed4','丁香紫':'#ab91cf'}
function syncTheme(){
 const value=localStorage.getItem(key)||''
 const color=/^#[\da-f]{6}$/i.test(value)?value:colors.奶油黄
 const root=document.documentElement
 root.style.setProperty('--accent',color)
 root.toggleAttribute('data-custom-theme',color!==colors.奶油黄)
 return color
}
syncTheme()
window.addEventListener('storage',syncTheme)

export function ResetIcon(){
 return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
  <path d="M3 5v5h5 M3.5 10A8.6 8.6 0 1 1 5 17"/>
  <circle cx="12" cy="12" r="2.8" fill="currentColor" stroke="none"/>
 </svg>
}
export function useTheme(){
 const [current,set]=useState(syncTheme)
 useEffect(()=>{
  const refresh=()=>set(syncTheme())
  window.addEventListener('storage',refresh)
  return ()=>window.removeEventListener('storage',refresh)
 },[])
 function choose(color:string){
  if(color===colors.奶油黄)localStorage.removeItem(key)
  else localStorage.setItem(key,color)
  set(syncTheme())
 }
 return {current,choose}
}
export function ThemePicker({current,choose}:ReturnType<typeof useTheme>){
 const [open,toggle]=useState(false)
 return <div className="theme-picker">
  <i className="ip-step">1</i><strong>主题色</strong>
  {Object.entries(colors).map(([name,color])=><button key={name} title={name} aria-label={name}
   style={{background:tint(color)}} aria-pressed={current===color} onClick={()=>choose(color)}/>)}
  <button className="palette-toggle" style={Object.values(colors).includes(current)?undefined:{background:tint(current),outline:'1.5px solid #967451'}} title="自定义主题色" aria-label="自定义主题色" aria-expanded={open} onClick={()=>toggle(!open)}><PaletteIcon/></button>
  {open&&<CreamPalette current={current} choose={choose} close={()=>toggle(false)}/>}
  <button className="ip-reset" aria-label="恢复颜色" title="恢复颜色" onClick={()=>choose(colors.奶油黄)}><ResetIcon/></button>
 </div>
}
