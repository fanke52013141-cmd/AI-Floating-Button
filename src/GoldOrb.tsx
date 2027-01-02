import {usePack,type Pack} from './ipPack'
import {geometry,clamp} from './layout'
import {useEffect,useRef,useState} from "react"
import {invoke} from "@tauri-apps/api/core"
type Job={id:string,name:string,sid:string,status:string}
type Entry={id:string,idle?:boolean}
export function useProjects(watch:boolean){
 const [jobs,setJobs]=useState<Job[]>([])
 useEffect(()=>{
  if(!watch)return
  let dead=false,t:number
  async function poll(){
   try{
    const data=await invoke<{projects:{id:string,name:string,enabled:boolean,sessions:string[]}[],rows:{sessionId:string,running:boolean,updated:number}[]}>('agent_call',{q:{op:'list'}})
    if(dead)return
    const rows=new Map(data.rows.map(r=>[r.sessionId,r]))
    const next:Job[]=[]
    for(const p of data.projects.filter(p=>p.enabled)){
     const all=p.sessions.map(id=>rows.get(id)).filter(r=>!!r).sort((a,b)=>b.updated-a.updated)
     const row=all.find(r=>r.running)||all[0]
     if(!row)continue
     let status=row.running?'进行中':'空闲'
     const previous=jobsRef.current.find(j=>j.id===p.id)
     if(!row.running&&previous?.sid===row.sessionId){
      status=previous.status
      if(status==='进行中'){
       const h=await invoke<{active:boolean,messages:{role:string}[]}>('agent_call',{q:{op:'history',project:p.id,id:row.sessionId,limit:10}})
       status=h.active?'进行中':h.messages.at(-1)?.role==='assistant'?'已完成':h.messages.at(-1)?.role==='error'?'失败':'已停止'
      }
     }
     next.push({id:p.id,name:p.name,sid:row.sessionId,status})
    }
    if(!dead){jobsRef.current=next;setJobs(next)}
   }catch{if(!dead){setJobs(jobsRef.current.map(j=>({...j,status:"连接中断"})))}}
   if(!dead)t=window.setTimeout(poll,1800)
  }
  void poll()
  return()=>{dead=true;clearTimeout(t)}
 },[watch])
 const jobsRef=useRef<Job[]>([])
 return jobs
}
export function GoldOrb({ids,preview}:{ids:string[],preview?:Pack}){
 const active=usePack(),pack=preview??active
 const g=pack.layout?geometry(pack,'think','orb'):null
 // Keep the overlay mounted through completion so departing bubbles can burst.
 const offset=g?clamp(g.top-g.v.gap-33,-6,55):0
 const canvas=useRef<HTMLCanvasElement>(null)
 const fx=useRef<{set:(items:Entry[])=>void,stop:()=>void}|null>(null)
 useEffect(()=>{
  fx.current=(window as any).mountGoldOrb(canvas.current,"/gold-bubble.png")
  return()=>fx.current?.stop()
 },[])
 useEffect(()=>{
  fx.current?.set(ids.map(id=>({id})))
 },[ids.join('|')])
 return <canvas ref={canvas} aria-hidden="true" style={{position:'absolute',width:112,height:112,bottom:-4-offset,right:g?clamp(44-g.anchor.x,-8,4):-4,pointerEvents:'none'}}/>
}
