import {geometry,type Scene} from './layout'
import type {Pack} from './ipPack'
import {usePack} from "./ipPack"
import {useEffect,useRef,useState} from "react"
import "./mascot.css"

export type Mood = "listen" | "think" | "speak" | "sleep"
export function Mascot({thinking,replying}:{thinking:boolean,replying:boolean}){
 const [idle,setIdle]=useState(false)
 const [tail,setTail]=useState(false)
 const wasSpeaking=useRef(false)
 useEffect(()=>{
  const hold=wasSpeaking.current&&!replying&&!thinking
  wasSpeaking.current=replying
  setTail(hold)
  if(!hold)return
  const timer=setTimeout(()=>setTail(false),1400)
  return ()=>clearTimeout(timer)
 },[replying,thinking])
 useEffect(()=>{
  setIdle(false)
  if(thinking||replying||tail)return
  let timer:number
  const wake=()=>{
   setIdle(false)
   clearTimeout(timer)
   timer=window.setTimeout(()=>setIdle(true),60000)
  }
  wake()
  const events=['pointerdown','pointermove','keydown','input','wheel','focus']
  events.forEach(e=>window.addEventListener(e,wake,{passive:true}))
  return ()=>{clearTimeout(timer);events.forEach(e=>window.removeEventListener(e,wake))}
 },[thinking,replying,tail])
 const mood:Mood=replying?'speak':thinking?'think':tail?'speak':idle?'sleep':'listen'
 return <Face mood={mood}/>
}

const alphabet='abcdefghijklmnopqrstuvwxyz'
function FloatingType(){
 const [step,advance]=useState(0)
 useEffect(()=>{
  if(window.matchMedia('(prefers-reduced-motion: reduce)').matches)return
  const timer=setInterval(()=>advance(n=>n+1),300)
  return ()=>clearInterval(timer)
 },[])
 const first=Math.max(0,step-3)
 return <span className="float-type">
  {Array.from({length:step-first+1},(_,i)=>{
   const n=first+i
   return <span key={n} className={'glyph lane-'+n%3}>{alphabet[n%26]}</span>
  })}
 </span>
}

// Each quadrant is an independently rendered pose. Only the small details move.
export function Face({mood}:{mood:Mood}){
 const pack=usePack()
 const {images}=pack
 if(pack.layout)return <div className="composer-peek fitted"><Fitted pack={pack} mood={mood} scene="chat"/></div>
 const src=images[mood]
 return <div className={'composer-peek mood-'+mood} aria-hidden="true">
  {mood==='think'&&<span className="question-stream">
   {Array.from({length:8},(_,i)=><span key={i} className="question-mark">?</span>)}
  </span>}
  {mood==='speak'&&<FloatingType/>}
  <span className="peek-whale" style={src?{backgroundImage:'url('+src+')',backgroundSize:'contain',backgroundPosition:'center'}:undefined}>
   {mood==='sleep'&&<img className="whale-bubble" alt="" src="/whale-bubble.png"/>}
   {mood==='speak'&&!src&&<svg className="mascot-face" viewBox="0 0 627 627">
    <ellipse cx="310" cy="394" rx="28" ry="24" fill="#f8dfdc"/>
    <g className="mascot-mouth">
     <path d="M291 380Q309 376 329 380Q330 410 310 411Q291 410 291 380" fill="#943f48"/>
     <path d="M295 398Q310 386 325 398Q322 410 310 410Q298 410 295 398" fill="#ff9c99"/>
    </g>
   </svg>}
  </span>
 </div>
}

export function Fitted({pack,mood,scene}:{pack:Pack,mood:Mood,scene:Scene}){
 const {image,anchor,v,left,top,w,h}=geometry(pack,mood,scene)
 const chat=scene==='chat'
 return <span className={'fit-stage mood-'+mood} aria-hidden="true">
  <img className="fit-body" style={image} src={pack.images[mood]} alt="" draggable={false}/>
  {chat&&<span className="mascot-hit" style={{left,top,width:w,height:h}}/>}
  <span className="fit-origin" style={{left:anchor.x,top:anchor.y}}>
   {mood==='sleep'&&<span className="fit-snot" style={{transform:'scale('+v.bubbleScale+')'}}><img className="whale-bubble" alt="" src="/whale-bubble.png"/></span>}
   {chat&&mood==='think'&&<span className="question-stream">{Array.from({length:8},(_,i)=><span key={i} className="question-mark">?</span>)}</span>}
   {chat&&mood==='speak'&&<FloatingType/>}
  </span>
 </span>
}
