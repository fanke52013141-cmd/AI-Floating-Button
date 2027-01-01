import {ComposerFrame,MessageItem,ChevronDownIcon,ExternalIcon,UpIcon,StopIcon} from "./ChatUI"
import {AgentPicture,type Picture} from './AgentPicture'
import {Picker,type RefItem} from './Picker'
import {useLayoutEffect,useState,useEffect,useRef} from "react"
import {invoke} from "@tauri-apps/api/core"
import "./agent.css"
type Project={id:string,name:string,path:string,enabled:boolean,sessions:string[]}
type Data={projects:Project[],rows:{sessionId:string,title:string,running:boolean}[]}
type History={messages:{role:string,text:string,images?:Picture[]}[],more:boolean,active:boolean}
function describe(text:string){
 if(text.includes('MODEL_CALL_FAILED'))return 'Harness 模型调用失败（'+(text.match(/模型 ([^ ]+) 调用失败/)?.[1]||'当前模型')+'）。请在 Harness 检查模型服务，消息已保留。'
 return text
}
const call=<T,>(op:string,params:object={})=>invoke<T>('agent_call',{q:{op,...params}})
export function useAgent(expanded:boolean){
 const [on,setOn]=useState(false),[drawer,setDrawer]=useState(true)
 const [data,setData]=useState<Data>(),[pid,setPid]=useState(''),[sid,setSid]=useState('')
 const [error,setError]=useState(''),[busy,setBusy]=useState(false),[filter,search]=useState('')
 const [permit,setPermit]=useState<Project>(),[hist,history]=useState<History>()
 const [limit,setLimit]=useState(50),[drafts,setDrafts]=useState<Record<string,string>>({})
 const [revision,bump]=useState(0),[confirmStop,stop]=useState(false)
 const [speaking,speak]=useState(false)
 useEffect(()=>{if(!expanded||!on||drawer){lastReply.current=undefined;speak(false)}},[expanded,on,drawer])
 const lastReply=useRef<string|undefined>(undefined)
 const [sending,setSending]=useState(false)
 const scroll=useRef<HTMLDivElement>(null),sticky=useRef(true),lock=useRef(false)
 const pin=useRef(false),[below,setBelow]=useState(false)
 const project=data?.projects.find(p=>p.id===pid)
 const row=(id:string)=>data?.rows.find(r=>r.sessionId===id)
 const key=sid||'new-'+pid,draft=drafts[key]||''
 const [tags,setTags]=useState<Record<string,RefItem[]>>({})
 const refs=tags[key]||[]
 const text=[...refs.map(r=>r.value),draft].filter(Boolean).join(' ')
 const creating=useRef(new Map<string,Promise<string>>())
 const current=useRef(key)
 current.current=key
 async function ensure(){
  if(sid)return sid
  let task=creating.current.get(key)
  if(!task){
   task=call<string>('create',{project:pid}).then(id=>{
    if(!id)throw Error('请刷新项目列表核对新会话')
    if(current.current===key){
     setDrafts(d=>({...d,[key]:'',[id]:d[key]||''}))
     setTags(t=>({...t,[key]:[],[id]:t[key]||[]}))
     setSid(id)
    }
    return id
   }).finally(()=>creating.current.delete(key))
   creating.current.set(key,task)
  }
  return task
 }
 const refresh=()=>bump(n=>n+1)
 const show=()=>{setUnlink(false);setDrawer(true);search('');setPermit(undefined);refresh()}
 const choose=(p:string,id='')=>{lastReply.current=undefined;speak(false);setPid(p);setSid(id);setDrawer(false);history(undefined);setError('');setLimit(50);sticky.current=true;pin.current=false;setBelow(false);stop(false);refresh()}
 useEffect(()=>{
  if(!on||!expanded||busy)return
  let dead=false,t:number
  const tick=async()=>{
   try{
    if(drawer||!data||!sid){
     const d=await call<Data>('list')
     if(dead)return
     setData(d)
     if(!drawer&&!d.projects.find(p=>p.id===pid&&p.enabled)){show();return}
    }
    if(!drawer&&sid){
     const h=await call<History>('history',{project:pid,id:sid,limit})
     if(dead)return
     const last=h.messages.at(-1)
     const reply=last?.role==='assistant'?h.messages.length+'|'+last.text:''
     if(lastReply.current!==undefined&&reply&&reply!==lastReply.current)speak(true)
     else speak(false)
     lastReply.current=reply
     history(h)
    }
    if(!dead)t=window.setTimeout(tick,drawer||!sid?5000:1800)
   }catch(e){if(!dead){setError(String(e));setData(undefined);history(undefined);setPermit(undefined);setDrawer(true);t=window.setTimeout(()=>{if(!dead){setError("");refresh()}},5000)}}
  }
  void tick()
  return ()=>{dead=true;clearTimeout(t)}
 },[on,expanded,drawer,pid,sid,busy,revision,limit])
 useLayoutEffect(()=>{
  const el=scroll.current
  if(!el||drawer||!on||!expanded)return
  const user=el.querySelectorAll<HTMLElement>('.msg.user')
  const last=user[user.length-1]
  if(pin.current&&last)el.scrollTop+=last.getBoundingClientRect().top-el.getBoundingClientRect().top-8
  else if(sticky.current)el.scrollTop=el.scrollHeight
  setBelow(el.scrollHeight-el.scrollTop-el.clientHeight>24)
 },[hist,drawer,on,expanded])
 function manual(){pin.current=false;sticky.current=false}
 async function run(fn:()=>Promise<void>){
  if(lock.current)return
  lock.current=true;setBusy(true);setError('')
  try{await fn()}catch(e){setError(String(e))}finally{setSending(false);lock.current=false;setBusy(false);refresh()}
 }
 function send(){
  if(!text.trim()||!project?.enabled||hist?.active||busy||sid&&!hist)return
  void run(async()=>{
   setSending(true);speak(false)
   if(!sid)lastReply.current=""
   const id=await ensure()
   sticky.current=true;pin.current=true
   const a=await call<{accepted:boolean}>('send',{project:pid,id,text})
   if(!a.accepted)throw Error('未确认发送，请先核对历史记录')
   setDrafts(d=>({...d,[id]:''}));setTags(t=>({...t,[id]:[]}))
  })
 }
 const launch=()=>run(async()=>{await call('launch');await new Promise(r=>setTimeout(r,2300))})
 const [unlink,setUnlink]=useState(false)
 const action=(label:string,shape:string,handle:()=>void,kind='')=>
  <button type="button" className={'tbtn ag-icon '+kind} disabled={busy} title={label} aria-label={label} onClick={handle}>
   <svg aria-hidden="true" viewBox="0 0 24 24"><path d={shape}/></svg>
  </button>
 const openIcon=action('打开 Harness','M11 4H6.5A2.5 2.5 0 0 0 4 6.5v11A2.5 2.5 0 0 0 6.5 20h11a2.5 2.5 0 0 0 2.5-2.5V13M11 13l9-9m-5.5 0H20v5.5',launch)
 const refreshIcon=action('刷新连接','M4 10a8.25 8.25 0 0 1 13.9-3.8L20 8.5M20 4v4.5h-4.5M20 14a8.25 8.25 0 0 1-13.9 3.8L4 15.5M4 20v-4.5h4.5',()=>{setError('');refresh()})
 const tools=<div className="ag-tools">{openIcon}{refreshIcon}</div>
 const releaseIcon=action('全部解除绑定','M9.5 10.5l-4.2 4.2a3.54 3.54 0 0 0 5 5l3.2-3.2M14.5 13.5l4.2-4.2a3.54 3.54 0 0 0-5-5l-3.2 3.2M4 7h2.5V4M20 17h-2.5v3',()=>setUnlink(true),'disconnect')
 const view=<section className={drawer||!data||permit?"ag":"agent-chat"}>
 {error&&<div className="ag-error">{error}<button onClick={()=>{setError('');refresh()}}>重试连接</button></div>}
 {!data?<div className="ag-center"><h3>连接 DeepSeek Harness</h3><p>使用本机桌面端的项目与历史会话。请确认连接插件已启用。</p>{tools}</div>
 :permit?<div className="ag-center"><h3>绑定「{permit.name}」</h3><p>{permit.path}</p><p>允许本机 Float 窗口查看这个项目的会话、发送和停止任务。Agent 可能按 Harness 设置执行命令和修改文件。重启 Harness 后需重新绑定。</p><button className="ag-gold" onClick={()=>run(async()=>{await call('enable',{project:permit.id});setPermit(undefined);search('');if(!permit.sessions.length){const d=await call<Data>('list');setData(d);if(!d.projects.find(p=>p.id===permit.id)?.sessions.length)choose(permit.id)}})}>确认绑定</button><button onClick={()=>setPermit(undefined)}>取消</button></div>
 :drawer?<>
 <div className="ag-row ag-heading"><b>项目与会话</b><div className="ag-tools" role="group" aria-label="项目操作">
 {action('新建项目','M3.5 6.5A2 2 0 0 1 5.5 4.5H10l2.5 2.5h6a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2ZM9 13h6m-3-3v6',()=>run(async()=>{
  const id=await call<string|null>('add');if(!id)return
  const d=await call<Data>('list');setData(d);search('');const p=d.projects.find(p=>p.id===id)
  if(p&&!p.enabled)setPermit(p);else if(p)search(p.name)
 }))}{openIcon}{refreshIcon}{releaseIcon}</div></div>
 {unlink&&<div className="ag-confirm" role="alertdialog" aria-label="全部解除绑定">
 <b>解除所有项目的绑定？</b><p>会清空浮窗中的 Agent 草稿，Harness 项目和历史对话会保留。</p>
 <button autoFocus onClick={()=>setUnlink(false)}>取消</button>
 <button disabled={busy} onClick={()=>run(async()=>{await call('unbind');setUnlink(false);setData(undefined);choose('');setDrafts({});setTags({});show()})}>确认解除</button></div>}
 <input value={filter} placeholder="搜索项目或已绑定会话" onChange={e=>search(e.target.value)}/>
 <div className="ag-scroll">
 {!data.projects.length&&<p>还没有项目。选择已有目录，或在目录选择器中新建文件夹。</p>}
 {filter&& !data.projects.some(p=>[p.name,...p.sessions.map(id=>row(id)?.title||'')].some(t=>t.toLowerCase().includes(filter.toLowerCase())))&&<p>没有匹配的项目或会话</p>}
 {data.projects.map(p=>{
 const matches=(s:string)=>s.toLowerCase().includes(filter.toLowerCase())
 const ids=p.sessions.filter(id=>matches(p.name)||matches(row(id)?.title||''))
 if(!matches(p.name)&&!ids.length)return null
 return <article key={p.id}><div className="ag-row"><b title={p.path}>{p.name}</b><button onClick={()=>p.enabled?choose(p.id):setPermit(p)}>{p.enabled?'＋ 新对话':'绑定'}</button></div>
 <small title={p.path}>{p.path}</small>
 {ids.map(id=><button className={'ag-session '+(id===sid?'selected':'')} key={id} onClick={()=>choose(p.id,id)}>{row(id)?.running?'● ':''}{row(id)?.title||'新对话 · '+id.slice(-6)}</button>)}</article>
 })}
 </div></>
 :<>
 <div className="messages-wrap">
 <div className="messages" ref={scroll} onWheel={manual} onTouchMove={manual} onPointerDown={e=>{if(e.target===e.currentTarget)manual()}} onScroll={e=>{const n=e.currentTarget;sticky.current=n.scrollHeight-n.scrollTop-n.clientHeight<2;setBelow(!sticky.current)}}>
 {hist?.more&&limit<500&&<button onClick={()=>{manual();setLimit(limit+50)}}>加载更早消息</button>}
 {sid&&!hist&&<p>正在读取会话…</p>}
 {hist?.messages.map((m,i)=>{
   const error=m.role==='error'?(m.text.includes('no API key')?'Harness 未配置模型密钥，请在原端的模型设置中配置。':describe(m.text)):undefined
   return <MessageItem key={i} agent message={{id:String(i),role:m.role==='user'?'user':'assistant',text:m.text,error}}>
    {m.images?.length?m.images.map((image,n)=><AgentPicture key={image.token+'-'+n} image={image} id={sid} project={pid}/>):null}
   </MessageItem>
 })}
 {hist?.active&&<p>{confirmStop?'再次点击停止按钮确认停止':'执行中，请在 Harness 查看工具与审批进度…'}</p>}
 </div>
 {below&&<button className="to-bottom" aria-label="回到底部" onClick={()=>{pin.current=false;sticky.current=true;const el=scroll.current;if(el)el.scrollTop=el.scrollHeight}}><ChevronDownIcon/></button>}
 </div>
 <footer className="composer-area">
 <ComposerFrame thinking={sending||!!hist?.active} replying={speaking}>
 <Picker actions={<>
   {hist?.active?
    <button className="send-btn stop" aria-label={confirmStop?'确认停止当前轮次':'停止'} disabled={busy}
     onClick={()=>confirmStop?run(async()=>{await call('cancel',{project:pid,id:sid});stop(false)}):stop(true)}>
     <StopIcon/>
    </button>:
    <button className="send-btn" aria-label="发送" disabled={busy||!text.trim()||!!sid&&!hist} onClick={send}><UpIcon/></button>}
  </>} label={project?.name||"Agent"} project={pid} id={sid} draft={draft} refs={refs} busy={busy} ensure={ensure} send={send} update={(v,r)=>{setDrafts(d=>({...d,[key]:v}));setTags(t=>({...t,[key]:r}))}} >
  <button className="mode-pill icon-only" aria-label="打开 Harness" disabled={busy} onClick={launch}><ExternalIcon/></button>
  </Picker>
 </ComposerFrame>
 </footer></>}
 </section>
 return {on,view,show,fresh(){
  if(busy)return
  if(drawer||!project?.enabled){show();setError("请在目标项目旁点击「＋ 新对话」");return}
  choose(pid)
 },openProject(p:string,id:string){setOn(true);setPermit(undefined);choose(p,id)},toggle(){setUnlink(false);setOn(!on);setError('');refresh()},escape(){if(!on)return false;if(unlink){setUnlink(false);return true}if(permit){setPermit(undefined);return true}if(drawer&&project?.enabled){setDrawer(false);return true}return false}}
}
