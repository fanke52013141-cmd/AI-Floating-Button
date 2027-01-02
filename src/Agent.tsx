import {ComposerFrame,MessageItem,ChevronDownIcon,ExternalIcon,UpIcon,StopIcon} from "./ChatUI"
import {AgentPicture,type Picture} from './AgentPicture'
import {Picker,type RefItem} from './Picker'
import {useLayoutEffect,useState,useEffect,useRef} from "react"
import {invoke} from "@tauri-apps/api/core"
import "./agent.css"
type Project={id:string,name:string,path:string,enabled:boolean,sessions:string[]}
type Model={provider:string,model:string,label:string,source:string}
const modelKey='float.agent.model'
function savedModel():Model|null{
 try{
  const m=JSON.parse(localStorage.getItem(modelKey)||'null')
  if(m&&typeof m==='object'&&typeof m.provider==='string'&&m.provider&&typeof m.model==='string'&&m.model)
   return {provider:m.provider,model:m.model,label:typeof m.label==='string'&&m.label?m.label:m.model,source:typeof m.source==='string'?m.source:''}
 }catch{}
 return null
}
type Data={protocolVersion?:number,agentSettings?:boolean,projects:Project[],rows:{sessionId:string,title:string,running:boolean}[]}
type History={messages:{role:string,text:string,images?:Picture[]}[],more:boolean,active:boolean}
function describe(text:string){
 if(text.includes('MODEL_CALL_FAILED'))return 'Harness 模型调用失败（'+(text.match(/模型 ([^ ]+) 调用失败/)?.[1]||'当前模型')+'）。请在 Harness 检查模型服务，消息已保留。'
 return text
}
const call=<T,>(op:string,params:object={})=>invoke<T>('agent_call',{q:{op,...params}})
export function useAgent(expanded:boolean){
 const [on,setOn]=useState(false),[drawer,setDrawer]=useState(true)
 const [data,setData]=useState<Data>(),[pid,setPid]=useState(''),[sid,setSid]=useState('')
 const [remember,setRemember]=useState(true)
 const [details,showDetails]=useState<string>()
 const [connection,setConnection]=useState('')
 const [error,setError]=useState(''),[busy,setBusy]=useState(false),[filter,search]=useState('')
 const [permit,setPermit]=useState<Project>(),[hist,history]=useState<History>()
 const [limit,setLimit]=useState(50),[drafts,setDrafts]=useState<Record<string,string>>({})
 const [revision,bump]=useState(0),[confirmStop,stop]=useState(false)
 const [speaking,speak]=useState(false)
 const [queuedAt,setQueuedAt]=useState(0)
 useEffect(()=>{if(!expanded||!on||drawer){lastReply.current=undefined;speak(false)}},[expanded,on,drawer])
 const lastReply=useRef<string|undefined>(undefined)
 const [sending,setSending]=useState(false)
 const scroll=useRef<HTMLDivElement>(null),sticky=useRef(true),lock=useRef(false)
 const pin=useRef(false),[below,setBelow]=useState(false)
 const project=data?.projects.find(p=>p.id===pid)
 const row=(id:string)=>data?.rows.find(r=>r.sessionId===id)
 const running=!!(hist?.active||(sid&&row(sid)?.running))
 useEffect(()=>{if(!running)stop(false)},[running])
 useEffect(()=>{if(!queuedAt)return;const t=window.setTimeout(()=>setQueuedAt(0),4000);return()=>window.clearTimeout(t)},[queuedAt])
 const key=sid||'new-'+pid,draft=drafts[key]||''
 const [tags,setTags]=useState<Record<string,RefItem[]>>({})
 const refs=tags[key]||[]
 const text=[...refs.map(r=>r.value),draft].filter(Boolean).join(' ')
 const hasText=!!text.trim()
 useEffect(()=>{if(confirmStop)stop(false)},[text])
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
  let dead=false,t:number,failures=0
  const tick=async()=>{
   try{
    const d=await call<Data>('connect',{autoStart:true})
    if(dead)return
    setData(d)
    if(!d.agentSettings){
     setConnection('Harness 仍在运行旧插件。请从系统托盘退出 Harness，浮窗会自动启动并重连。退出前请先完成正在运行的任务。')
     t=window.setTimeout(tick,3000)
     return
    }
    failures=0
    setConnection('')
    if(!drawer&&!d.projects.find(p=>p.id===pid&&p.enabled)){
     setError('连接已恢复，请重新绑定原项目。草稿保留在原会话中。')
     show();return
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
   }catch(e){
    if(dead)return
    const message=String(e).replace(/^Error: /,'')
    if(/会话已被移除|找不到该项目|请先授权/.test(message)){
     setError(message);show();return
    }
    if(/^AG00[159]|^AG012|多个 Harness 实例/.test(message)){
     setConnection(message);return
    }
    failures++
    setConnection(message.startsWith('未连接')?
     (failures<4?'正在连接 Harness…':'等待 Harness 连接，请确认 Float 插件已启用。正在自动重试…'):
     message+' · 正在自动重试')
    t=window.setTimeout(tick,Math.min(15000,1000*2**Math.min(4,failures-1)))
   }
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
  if(connection||!text.trim()||!project?.enabled||busy||sid&&!hist)return
  const append=running
  stop(false)
  void run(async()=>{
   const live=await call<Data>('connect',{autoStart:true})
   if(!live.agentSettings||!live.projects.some(p=>p.id===pid&&p.enabled)){refresh();return}
   setSending(true);speak(false)
   if(!sid)lastReply.current=""
   const id=await ensure()
   sticky.current=true;pin.current=true
   const a=await call<{accepted:boolean}>('send',{project:pid,id,text,selection:savedModel()})
   if(!a.accepted)throw Error('未确认发送，请先核对历史记录')
   setDrafts(d=>({...d,[id]:''}));setTags(t=>({...t,[id]:[]}))
   if(append)setQueuedAt(Date.now())
  })
 }
 const launch=()=>run(async()=>{await call('launch');await new Promise(r=>setTimeout(r,2300))})
 const [models,setModels]=useState<Model[]>()
 const [selected,select]=useState(savedModel)
 useEffect(()=>{setModels(undefined)},[expanded,on,drawer,sid])
 function pick(m:Model|null){
  try{if(m)localStorage.setItem(modelKey,JSON.stringify(m));else localStorage.removeItem(modelKey)}catch{}
  select(m);setModels(undefined)
 }
 const settings=()=>run(async()=>{
  if(!(await call<Data>('connect',{autoStart:true})).agentSettings){refresh();return}
  select(savedModel());setModels(await call<Model[]>('models'))
 })
 const chip='M6 5h12a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1ZM9 9h6v6H9ZM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3'
 const [unlink,setUnlink]=useState(false)
 const action=(label:string,shape:string,handle:()=>void,kind='')=>
  <button type="button" className={'tbtn ag-icon '+kind} disabled={busy} title={label} aria-label={label} onClick={handle}>
   <svg aria-hidden="true" viewBox="0 0 24 24"><path d={shape}/></svg>
  </button>
 const openIcon=action('打开 Harness','M11 4H6.5A2.5 2.5 0 0 0 4 6.5v11A2.5 2.5 0 0 0 6.5 20h11a2.5 2.5 0 0 0 2.5-2.5V13M11 13l9-9m-5.5 0H20v5.5',launch)
 const diagnose=()=>run(async()=>{
  const v=await call<{float:string,harness:string,status:string,plugin:boolean,profile:boolean}>('diagnostics')
  const status:Record<string,string>={ready:'已连接',legacy:'已连接（兼容模式）',offline:'等待连接',reload:'需重启 Harness',incompatible:'版本不兼容'}
  showDetails(['Float  '+v.float,'Harness  '+(v.harness||'未识别'),'连接  '+(status[v.status]||'待检测'),'插件文件  '+(v.plugin?'已校验':'待修复'),'桌面配置  '+(v.profile?'已找到':'未找到')].join('\n'))
 })
 const maintain=(op:'repair'|'pickHarness')=>run(async()=>{
  showDetails(undefined);setConnection('正在检查 Harness…')
  try{await call(op);setConnection('')}catch(e){setConnection(String(e))}
 })
 const refreshIcon=<span style={{display:'inline-flex'}} onContextMenu={e=>{e.preventDefault();void diagnose()}}>{action('刷新连接','M4 10a8.25 8.25 0 0 1 13.9-3.8L20 8.5M20 4v4.5h-4.5M20 14a8.25 8.25 0 0 1-13.9 3.8L4 15.5M4 20v-4.5h4.5',()=>{setError('');refresh()})}</span>
 const tools=<div className="ag-tools">{openIcon}{action('设置模型',chip,settings)}{refreshIcon}</div>
 const releaseIcon=action('全部解除绑定','M9.5 10.5l-4.2 4.2a3.54 3.54 0 0 0 5 5l3.2-3.2M14.5 13.5l4.2-4.2a3.54 3.54 0 0 0-5-5l-3.2 3.2M4 7h2.5V4M20 17h-2.5v3',()=>setUnlink(true),'disconnect')
 const view=<section className={drawer||!data||permit?"ag":"agent-chat"}>
 {connection&&<div className="ag-error" role="status">{connection}<button onClick={()=>{setError('');refresh()}}>立即检查</button><button onClick={diagnose}>连接管理</button></div>}
 {!connection&&error&&<div className="ag-error">{error}<button aria-label="关闭提示" onClick={()=>setError('')}>×</button></div>}
 {!data?<div className="ag-center"><h3>正在连接 Agent</h3><p>自动检测安装位置和连接组件</p><button onClick={()=>maintain('pickHarness')}>选择 Harness 程序</button>{tools}</div>
 :permit?<div className="ag-center"><h3>绑定「{permit.name}」</h3><p>{permit.path}</p><p>允许本机 Float 窗口查看这个项目的会话、发送和停止任务。发送时遵循 Harness 当前的权限和审批设置；需要审批时请在 Harness 中操作。</p>{data.protocolVersion===2?<label><input type="checkbox" checked={remember} onChange={e=>setRemember(e.target.checked)}/> 在本机记住此项目的绑定</label>:<small>本次绑定在 Harness 退出前有效。下次启动 Harness 后可记住绑定。</small>}<button className="ag-gold" onClick={()=>run(async()=>{await call('enable',{project:permit.id,remember:data.protocolVersion===2&&remember});setPermit(undefined);search('');if(!permit.sessions.length){const d=await call<Data>('list');setData(d);if(!d.projects.find(p=>p.id===permit.id)?.sessions.length)choose(permit.id)}})}>确认绑定</button><button onClick={()=>setPermit(undefined)}>取消</button></div>
 :drawer?<>
 <div className="ag-row ag-heading"><b>项目与会话</b><div className="ag-tools" role="group" aria-label="项目操作">
 {action('新建项目','M3.5 6.5A2 2 0 0 1 5.5 4.5H10l2.5 2.5h6a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2ZM9 13h6m-3-3v6',()=>run(async()=>{
  const id=await call<string|null>('add');if(!id)return
  const d=await call<Data>('list');setData(d);search('');const p=d.projects.find(p=>p.id===id)
  if(p&&!p.enabled)setPermit(p);else if(p)search(p.name)
 }))}{openIcon}{action('设置模型',chip,settings)}{refreshIcon}{releaseIcon}</div></div>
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
 {running&&<p>{confirmStop?'再次点击停止按钮确认停止':'执行中，可在下方继续输入追加消息，或到 Harness 查看审批进度…'}</p>}
 {queuedAt>0&&<p className="ag-queued" role="status">已追加到队列，当前任务结束后执行</p>}
 </div>
 {below&&<button className="to-bottom" aria-label="回到底部" onClick={()=>{pin.current=false;sticky.current=true;const el=scroll.current;if(el)el.scrollTop=el.scrollHeight}}><ChevronDownIcon/></button>}
 </div>
 <footer className="composer-area">
 <ComposerFrame files={{project:project?.path||'',scope:key,reject:setError,accept:paths=>{
   if(busy||!project?.enabled){setError('请等待项目就绪后再拖入文件');return}
   setError('')
   setTags(prev=>{
     const next=[...(prev[key]||[])]
     for(const name of paths){
       const value=/\s/.test(name)?'@"'+name+'"':'@'+name
       if(!next.some(t=>t.value===value))next.push({name,value})
     }
     return {...prev,[key]:next}
   })
 }}} thinking={sending||running} replying={speaking}>
 <Picker actions={<>
    <button className={'send-btn'+(hasText||!running?'':' stop')}
     aria-label={hasText?(running?'追加发送':'发送'):running?(confirmStop?'确认停止当前轮次':'停止'):'发送'}
     title={hasText?(running?'追加发送，当前任务结束后执行':'发送'):running?(confirmStop?'再次点击停止':'停止'):'发送'}
     disabled={hasText?(busy||!!connection||!!sid&&!hist):(!running||busy)}
     onClick={()=>{
      if(hasText){send();return}
      if(confirmStop)void run(async()=>{await call('cancel',{project:pid,id:sid});stop(false)})
      else stop(true)
     }}>
     {hasText||!running?<UpIcon/>:<StopIcon/>}
    </button>
  </>} label={project?.name||"Agent"} project={pid} id={sid} draft={draft} refs={refs} busy={busy} ensure={ensure} send={send} update={(v,r)=>{setDrafts(d=>({...d,[key]:v}));setTags(t=>({...t,[key]:r}))}} >
  <button className="mode-pill icon-only" aria-label="打开 Harness" disabled={busy} onClick={launch}><ExternalIcon/></button>
  <button className="mode-pill model-pill" aria-pressed={!!selected||!!models} aria-label="设置模型" title={selected?`${selected.label} · ${selected.source} · ${selected.model}`:'沿用当前会话的模型'} disabled={busy} onClick={settings}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round"><path d={chip}/></svg><span>{selected?.label||'沿用会话模型'}</span></button>
  </Picker>
 </ComposerFrame>
 </footer></>}
 {details&&<div className="model-layer" onClick={()=>showDetails(undefined)} onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();showDetails(undefined)}}}>
  <div className="model-menu" role="dialog" aria-label="连接管理" onClick={e=>e.stopPropagation()}>
   <div className="ag-row"><b>连接管理</b><button autoFocus aria-label="关闭" onClick={()=>showDetails(undefined)}>×</button></div>
   <p style={{whiteSpace:'pre-wrap',lineHeight:1.8}}>{details}</p>
   <button onClick={()=>maintain('repair')}>重新检测并修复</button>
   <button onClick={()=>maintain('pickHarness')}>选择 Harness 程序</button>
   <button onClick={()=>run(async()=>{await invoke('export_chat_txt',{text:details})})}>导出诊断摘要</button>
  </div>
 </div>}
 {models&&<div className="model-layer" onClick={()=>setModels(undefined)} onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();setModels(undefined)}}}>
  <div className="model-menu" role="dialog" aria-label="设置模型" onClick={e=>e.stopPropagation()}>
   <div className="ag-row"><b>Agent 模型</b><button autoFocus aria-label="关闭" onClick={()=>setModels(undefined)}>×</button></div>
   <small>下次发送时生效，切换模型会同步 Harness 默认模型。</small>
   <button aria-pressed={!selected} onClick={()=>pick(null)}>沿用会话模型</button>
   {!models.length&&<small>没有可用模型，请检查 Harness 的模型配置。</small>}
   {models.map(m=><button key={JSON.stringify([m.provider,m.model])} aria-pressed={m.provider===selected?.provider&&m.model===selected?.model} onClick={()=>pick(m)}>{m.label}<small>{m.source} · {m.model}</small></button>)}
  </div>
 </div>}
 </section>
 return {on,view,show,fresh(){
  if(busy)return
  if(drawer||!project?.enabled){show();setError("请在目标项目旁点击「＋ 新对话」");return}
  choose(pid)
 },openProject(p:string,id:string){setOn(true);setPermit(undefined);choose(p,id)},toggle(){setUnlink(false);setOn(!on);setError('');refresh()},escape(){if(!on)return false;if(unlink){setUnlink(false);return true}if(permit){setPermit(undefined);return true}if(drawer&&project?.enabled){setDrawer(false);return true}return false}}
}
