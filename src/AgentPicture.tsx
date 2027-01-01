import {useEffect,useRef,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import './picture.css'

export type Picture={token:string,name?:string,width?:number,height?:number}
export function AgentPicture({image,project,id}:{image:Picture,project:string,id:string}){
 const box=useRef<HTMLDivElement>(null),modal=useRef<HTMLDialogElement>(null)
 const [src,show]=useState(''),[error,fail]=useState(''),[attempt,retry]=useState(0)
 const label=image.name||'会话图片'
 useEffect(()=>{
  const el=box.current
  if(!el)return
  let stale=false
  const observer=new IntersectionObserver(entries=>{
   if(!entries.some(entry=>entry.isIntersecting))return
   observer.disconnect()
   invoke<string>('agent_call',{q:{op:'image',project,id,token:image.token}})
    .then(url=>{if(!stale)show(url)})
    .catch(e=>{if(!stale)fail(String(e).includes('11 MB')?'图片超过 11 MB，请在 Harness 查看':'加载失败，点击重试')})
  },{rootMargin:'140px'})
  observer.observe(el)
  return ()=>{stale=true;observer.disconnect()}
 },[project,id,image.token,attempt])
 const aspect=image.width&&image.height?image.width/image.height:1.5
 return <div ref={box} className="ag-pic">
 {error?<button onClick={()=>{fail('');show('');retry(n=>n+1)}}>{error}</button>:
 <button aria-label={'放大 '+label} disabled={!src} style={{aspectRatio:Math.max(.85,Math.min(3,aspect))}} onClick={()=>modal.current?.showModal()}>
 {src?<img alt={label} src={src} onError={()=>fail('无法显示图片，点击重试')}/>: '加载图片…'}
 </button>}
 <dialog ref={modal} className="ag-zoom" aria-label={label} onKeyDown={e=>e.stopPropagation()} onClick={()=>modal.current?.close()}>
 {src&&<img src={src} alt={label}/>}<button aria-label="关闭图片">×</button>
 </dialog>
 </div>
}
