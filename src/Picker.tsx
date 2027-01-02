import {PaperclipIcon} from "./ChatUI"
import {useLayoutEffect,useEffect,useRef,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import './picker.css'

type Kind='skills'|'files'|'plugins'
export type RefItem={name:string,value:string,description?:string}
const tabs={skills:'技能',files:'文件',plugins:'插件'}
const hints:Record<string,string>={
 'computer-use':'操作电脑和浏览器','design-md':'提炼设计系统','diagnose-windows-sandbox-acl':'诊断 Windows 沙箱权限',
 'dreamina-cli':'即梦图片与视频','dsh-doc':'查询 Harness 文档','dsh-upgrade-plugin':'修复升级后的插件',
 'enhance-prompt':'优化界面设计提示词','github-kb':'管理 GitHub 知识库','office':'处理 Word、Excel、PPT 文档',
 'react-vite-dashboard':'生成 React 仪表盘',remotion:'制作演示视频','shadcn-ui':'搭建界面组件',
 'site-md':'整理网站规划','stitch-loop':'迭代生成网站','taste-design':'设计风格与规范','toapis-image-gen':'生成和编辑图片'
}
function match(s:string,q:string){
 let i=0
 for(const c of s.toLowerCase())if(c===q[i])i++
 return i===q.length
}
type Props={actions:React.ReactNode,label:string,children:React.ReactNode,project:string,id:string,draft:string,busy:boolean,refs:RefItem[],ensure:()=>Promise<string>,update:(s:string,r:RefItem[])=>void,send:()=>void}
export function Picker({actions,label,children,project,id,draft,busy,refs,ensure,update,send}:Props){
 const input=useRef<HTMLTextAreaElement>(null)
 const [token,setToken]=useState<{start:number,end:number,mark:string,q:string,manual?:boolean}>()
 const [tab,setTab]=useState<Kind>('skills'),[pos,index]=useState(0)
 const [items,fill]=useState<RefItem[]>([]),[note,status]=useState('')
 const [retry,again]=useState(0)
 const q=token?.q.toLowerCase()||''
 const fileQ=tab==='files'?token?.q:''
 const active=!!token
 const rows=items.filter(r=>!refs.some(t=>t.value===r.value)&&(tab==='files'||!q||match(r.name,q)||(hints[r.name]||'').includes(q)||r.description?.toLowerCase().includes(q)))
 function scan(el:HTMLTextAreaElement){
  const end=el.selectionStart,m=el.value.slice(0,end).match(/(?:^|\s)([/@])([^\s@]*)$/)
  if(token?.manual && end>=token.start && end===el.selectionEnd){
   const q=el.value.slice(token.start,end)
   if(!/[\s@]/.test(q)){setToken({...token,end,q});index(0);return}
  }
  if(!m||end!==el.selectionEnd){setToken(undefined);return}
  const start=end-m[2].length-1
  let replaceEnd=end
  while(replaceEnd<el.value.length&&!/[\s@]/.test(el.value[replaceEnd]))replaceEnd++
  if(!token||token.start!==start||token.mark!==m[1])setTab('skills')
  setToken({start,end:replaceEnd,mark:m[1],q:m[2]});index(0)
 }
 useEffect(()=>{if(busy)setToken(undefined)},[busy])
 useEffect(()=>{
  if(!active)return
  let stale=false
  fill([]);status('正在读取'+tabs[tab]+'…')
  const timer=setTimeout(async()=>{
   try{
    const sid=id||await ensure()
    if(stale)return
    const list=await invoke<RefItem[]>('agent_call',{q:{op:tab,project,id:sid,query:fileQ}})
    if(stale)return
    fill(list.map(r=>({...r,value:tab==='skills'?'/'+r.name:r.value})));status('')
   }catch(e){if(!stale)status('读取失败，点击重试 · '+String(e).slice(0,90))}
  },id?100:230)
  return ()=>{stale=true;clearTimeout(timer)}
 },[active,tab,project,id,fileQ,retry])
 useEffect(()=>{if(active)input.current?.parentElement?.querySelector('.pick-current')?.scrollIntoView({block:'nearest'})},[pos,active,items])
 function pick(item:RefItem){
  if(!token||busy)return
  const at=token.start
  update(draft.slice(0,at)+draft.slice(token.end),[...refs,item])
  setToken(undefined)
  requestAnimationFrame(()=>{input.current?.focus();input.current?.setSelectionRange(at,at)})
 }
 useLayoutEffect(()=>{
  const el=input.current
  if(el){el.style.height='auto';el.style.height=Math.min(el.scrollHeight,120)+'px'}
 },[draft,id])
 function openTab(kind:Kind){
  const el=input.current
  if(!el)return
  el.focus()
  const at=el.selectionStart
  setToken(token?{...token,mark:'@'}:{start:at,end:at,mark:'@',q:'',manual:true})
  setTab(kind);index(0)
 }
 return <div className="pick-wrap" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setToken(undefined)}}>
 {token&&<div className="pick-panel" onMouseDown={e=>e.preventDefault()}>
 <div className="pick-tabs">{(token.mark==='/'?['skills'] as Kind[]:Object.keys(tabs) as Kind[]).map(k=><button key={k} aria-pressed={k===tab} onClick={()=>{setTab(k);index(0)}}>{tabs[k]}</button>)}<button aria-label="关闭候选" onClick={()=>setToken(undefined)}>×</button></div>
 <div className="pick-list">{note?<button disabled={!note.startsWith('读取失败')} onClick={()=>again(n=>n+1)}>{note}</button>:!rows.length?<small>没有匹配的{tabs[tab]}</small>:rows.map((r,i)=><button key={r.value} className={i===pos?'pick-current':''} title={r.description||r.name} onClick={()=>pick(r)}><b>{r.name}</b><small>{tab==='skills'?hints[r.name]||r.description:r.description}</small></button>)}</div>
 </div>}
 {!!refs.length&&<div className="pick-tags">{refs.map(t=><button key={t.value} disabled={busy} title={t.value} aria-label={'移除 '+t.name} onClick={()=>update(draft,refs.filter(r=>r!==t))}>{t.value[0]}{t.name} ×</button>)}</div>}
 <textarea className="composer-input" rows={1} spellCheck={false} ref={input} disabled={busy} value={draft} placeholder={`给 ${label} 发送消息`} aria-label={`给 ${label} 发送消息`} onChange={e=>{update(e.target.value,refs);scan(e.target)}} onClick={e=>scan(e.currentTarget)}
 onKeyUp={e=>{if(['ArrowLeft','ArrowRight','Home','End'].includes(e.key))scan(e.currentTarget)}}
 onKeyDown={e=>{
  if(e.nativeEvent.isComposing)return
  if(token){
   if(e.key==='Escape'){e.preventDefault();e.stopPropagation();setToken(undefined);return}
   if(['ArrowUp','ArrowDown'].includes(e.key)&&rows.length){e.preventDefault();index((pos+(e.key==='ArrowUp'?-1:1)+rows.length)%rows.length);return}
   if((e.key==='Enter'||e.key==='Tab')&&!e.shiftKey){e.preventDefault();if(rows[pos])pick(rows[pos]);return}
  }
  if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();send()}
 }}/>
 <div className="composer-bar">
  <div className="modes">
   <button className="mode-pill icon-only" disabled={busy} aria-label="选择技能" aria-pressed={!!token&&tab==="skills"} onClick={()=>openTab('skills')}>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8"><path d="M10 4Q10 12 2 12Q10 12 10 20Q10 12 18 12Q10 12 10 4ZM19 2v6m-3-3h6"/></svg>
   </button>
   {children}
  </div>
  <div className="composer-right"><button className="icon-btn" disabled={busy} aria-label="引用项目文件" aria-pressed={!!token&&tab==="files"} onClick={()=>openTab('files')}><PaperclipIcon/></button>{actions}</div>
 </div>
 </div>
}
