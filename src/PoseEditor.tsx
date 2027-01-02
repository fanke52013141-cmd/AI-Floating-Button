import {useEffect,useRef,useState,type PointerEvent} from 'react'
import {Peek} from './Peek'
import {peekDefaults,type Side} from './layout'
import {slots,peeks,keys,type Pack,type Slot} from './ipPack'
import {pointKey,geometry,normalize,clamp,type Pose,type Scene} from './layout'
import {Fitted} from './Mascot'
import {GoldOrb} from './GoldOrb'
import {ResetIcon} from './ThemePicker'
import './pose-editor.css'

function NumericValue({title,value,min,max,change}:{title:string,value:number,min:number,max:number,change:(v:number)=>void}){
 const [draft,setDraft]=useState<string>()
 return <input type="number" aria-label={title+'数值'} value={draft??Math.round(value)} min={min} max={max} step={1}
  onFocus={e=>e.currentTarget.select()}
  onChange={e=>{
   const raw=e.target.value
   setDraft(raw)
   if(raw!==''&&Number.isFinite(+raw))change(clamp(Math.round(+raw),min,max))
  }}
  onBlur={()=>setDraft(undefined)}
  onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();e.currentTarget.blur()}}}/>
}
export function PoseEditor({initial,start,close,save,busy,note}:{
 initial:Pack,start:Slot,close:()=>void,save:(p:Pack)=>void,busy:boolean,note:string
}){
 const [pack,set]=useState(initial)
 const [slot,select]=useState(start)
 const [scene,switchTo]=useState<Scene>('chat')
 const [count,changeCount]=useState(3)
 const [side,pick]=useState<Side>()
 const peek=side?pack.layout?.[side]??peekDefaults:peekDefaults
 function changePeek(diff:Partial<typeof peekDefaults>){
  if(side)set({...pack,layout:{...pack.layout!,[side]:{...peek,...diff}}})
 }
 const stage=useRef<HTMLDivElement>(null)
 useEffect(()=>{
  const el=stage.current;if(!el)return
  const block=(e:WheelEvent)=>e.preventDefault()
  el.addEventListener('wheel',block,{passive:false})
  return ()=>el.removeEventListener('wheel',block)
 },[side])
 const drag=useRef<{x:number,y:number,anchor:boolean,v:Pose}|undefined>(undefined)
 const chat=scene==='chat',key=pointKey(slot)
 const {image,anchor,v,left,top,w,h}=geometry(pack,slot,scene)
 const shift=v[scene]
 const effect=slot==='sleep'||(chat&&(slot==='think'||slot==='speak'))
 function update(diff:Partial<Pose>){
  set({...pack,layout:{...pack.layout!,[slot]:{...v,...diff}}})
 }
 function scale(value:number){update({[scene]:{...shift,scale:clamp(value,.5,1.5)}})}
 function begin(e:PointerEvent<HTMLDivElement>){
  e.currentTarget.setPointerCapture(e.pointerId)
  drag.current={x:e.clientX,y:e.clientY,v,anchor:(e.target as Element).closest('.ip-pin')!==null}
 }
 function move(e:PointerEvent<HTMLDivElement>){
  const d=drag.current
  if(!d)return
  const ratio=96/e.currentTarget.getBoundingClientRect().width
  const dx=(e.clientX-d.x)*ratio,dy=(e.clientY-d.y)*ratio
  const p=d.v[key],s=d.v[scene]
  if(d.anchor)update({[key]:{x:clamp(p.x+dx/image.width,0,1),y:clamp(p.y+dy/image.height,0,1)}})
  else update({[scene]:{...s,x:clamp(s.x+dx/96,-.45,.45),y:clamp(s.y+dy/96,-.35,.35)}})
 }
 function slider(title:string,value:number,min:number,max:number,unit:string,change:(n:number)=>void){
  return <div className="pose-setting" key={title}>{title}<input aria-label={title} type="range" min={min} max={max} value={Math.round(value)} onChange={e=>change(+e.target.value)}/><span><NumericValue {...{title,value,min,max,change}}/>{unit}</span></div>
 }
 return <div className="ip-page ip-edit" role="dialog" aria-label="形象调整">
  <header><b>形象调整</b><button aria-label="取消调整" onClick={close}>×</button></header>
  <div className="ip-content">
   <div className="ip-tabs pose-tabs">{keys.map(k=><button key={k} aria-pressed={!side&&slot===k} onClick={()=>{pick(undefined);select(k);if(k==='listen')switchTo('chat')}}>{slots[k]}</button>)}{peeks.map((k,i)=><button key={k} aria-pressed={side===k} onClick={()=>pick(k)}>{i?'右侧偷看':'左侧偷看'}</button>)}</div>
   {side?<><div className="ip-stage peek-demo"><div className={'orb tucked '+(side==='peek-left'?'left':'right')}><Peek pack={pack} side={side}/></div></div>
   {slider('角色大小',peek.size,60,110,'%',size=>changePeek({size}))}
   {slider('隐藏深度',peek.inset,0,24,'px',inset=>changePeek({inset}))}
   {!pack.images[side]&&<small>当前角色包缺少这张图，预览使用内置形象。</small>}
   </>:<>
   <div className="ip-tabs">
    <button aria-pressed={chat} onClick={()=>switchTo('chat')}>对话输入框</button>
    <button aria-pressed={!chat} onClick={()=>{switchTo('orb');if(slot==='listen')select('sleep')}}>桌面悬浮球</button>
   </div>
   <div className={'ip-stage '+(chat?'chat':'desktop')}>
    {chat&&<div className="ip-mock">给 DeepSeek 发送消息</div>}
    <div ref={stage} className="ip-canvas" onPointerDown={begin} onPointerMove={move} onLostPointerCapture={()=>drag.current=undefined}
     onWheel={e=>{e.stopPropagation();scale(shift.scale-Math.sign(e.deltaY)*.05)}}>
     <Fitted pack={pack} mood={slot} scene={scene}/>
     {!chat&&slot==='think'&&<GoldOrb preview={pack} ids={['1','2','3'].slice(0,count)}/>}
     <div className="ip-hit" style={{left,top,width:w,height:h}}/>
     {effect&&<span className="ip-pin" style={{left:anchor.x,top:anchor.y}} title={{nose:'鼻尖',mouth:'嘴巴',head:'头顶'}[key]}/>}
    </div>
   </div>
   <small>拖动角色移位 · 滚轮缩放{effect?' · 拖动圆点定位'+{nose:'鼻尖',mouth:'嘴巴',head:'头顶'}[key]:''}</small>
   {slider('角色大小',shift.scale*100,50,150,'%',n=>scale(n/100))}
   {slot==='sleep'&&slider('泡泡大小',v.bubbleScale*100,40,170,'%',n=>update({bubbleScale:n/100}))}
   {chat&&slider('边框重叠',v.overlap,0,12,'px',n=>update({overlap:n}))}
   {!chat&&slot==='think'&&<>
    {slider('项目数量',count,1,3,'',changeCount)}
    {slider('泡泡间距',v.gap,0,18,'px',n=>update({gap:n}))}
   </>}
   </>}
  </div>
  <footer>{note&&<small>{note}</small>}<div className="ip-row">
   <button className="ip-reset" title="重置当前姿势" aria-label="重置当前姿势" onClick={()=>side?changePeek(peekDefaults):update(normalize(null,pack.boxes)[slot])}><ResetIcon/></button>
   <button disabled={busy} onClick={()=>save(pack)}>保存调整</button>
  </div></footer>
 </div>
}
