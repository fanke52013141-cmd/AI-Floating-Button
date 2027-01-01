import {useEffect,useRef,useState,type KeyboardEvent,type RefObject} from 'react'
import './prompts.css'

// 按钮仅显示图标。用 aria-label 提供读屏名称，避免 title 产生悬停气泡。
function PromptAction({kind,onClick}:{kind:'add'|'close',onClick:()=>void}){
 const add=kind==='add'
 return <button type="button" className="pt-icon" aria-label={add?'新建提示词':'关闭提示词'} onClick={onClick}>
  <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
   <path d={add?'M12 4v16M4 12h16':'M5 5l14 14M19 5 5 19'}/>
  </svg>
 </button>
}

type Template={id:string,name:string,body:string,version:string}
type Use={id:string,version:string,count:number}
const library='float.prompts.v1',key=(href:string)=>library+':'+href
function load<T>(name:string,fallback:T):T{
 try{return JSON.parse(localStorage.getItem(name)||'null')??fallback}catch{return fallback}
}
const prefix='【本轮提示词】\n',separator='\n\n【用户消息】\n'
export function visibleText(s:string){
 const idx=s.lastIndexOf(separator)
 return s.startsWith(prefix)&&idx>0?s.slice(idx+separator.length):s
}
export function compose(text:string,body:string,count:number){
 return count%12===0?prefix+body+separator+text:text
}
export function usePrompts(input:RefObject<HTMLTextAreaElement|null>,draft:string,setDraft:(s:string)=>void,notify:(s:string)=>void){
 const [all,list]=useState<Template[]>(()=>load(library,[]))
 const [use,select]=useState<Use>()
 const href=useRef('')
 const [token,menu]=useState<{start:number,end:number,q:string}>()
 const [pos,index]=useState(0)
 const dialog=useRef<HTMLDialogElement>(null)
 const pressedOutside=useRef(false)
 function dismiss(){
  menu(undefined)
  dialog.current?.close()
 }
 // 原生 dialog 会把外部点击交给自己，按下和松开都在外面才关闭，避免拖选文字误关。
 function outside(e:{target:EventTarget,currentTarget:HTMLDialogElement,clientX:number,clientY:number}){
  if(e.target!==e.currentTarget)return false
  const r=e.currentTarget.getBoundingClientRect()
  return e.clientX<r.left||e.clientX>=r.right||e.clientY<r.top||e.clientY>=r.bottom
 }
 useEffect(()=>{
  const onBlur=()=>{if(dialog.current?.open)dismiss()}
  window.addEventListener('blur',onBlur)
  return ()=>window.removeEventListener('blur',onBlur)
 },[])
 const [edit,form]=useState<Template>()
 const [error,warn]=useState(''),[remove,confirm]=useState('')
 const active=all.find(t=>t.id===use?.id)
 const count=active&&use?.version===active.version?use.count:0
 const rows=all.filter(t=>t.name.toLowerCase().includes(token?.q.toLowerCase()||''))
 useEffect(()=>{
  function sync(e:StorageEvent){
   if(e.key===library)list(load(library,[]))
   if(href.current&&e.key===key(href.current))select(load(key(href.current),undefined))
  }
  window.addEventListener('storage',sync)
  return ()=>window.removeEventListener('storage',sync)
 },[])
 function openChat(path=''){
  href.current=path
  select(path?load(key(path),undefined):undefined);menu(undefined)
 }
 function remember(next?:Use){
  select(next)
  if(!href.current)return
  try{
   if(next)localStorage.setItem(key(href.current),JSON.stringify(next))
   else localStorage.removeItem(key(href.current))
  }catch{notify('无法保存此会话的提示词设置')}
 }
 function prepare(text:string){
  let counted=false
  const next=active?{id:active.id,version:active.version,count:count+1}:undefined
  return {text:active?compose(text,active.body,count):text,ack(path?:string){
   const changed=!href.current&&path?.startsWith('/a/chat/s/')
   if(changed)href.current=path!
   if(next&&(!counted||changed)){counted=true;remember(next)}
  }}
 }
 function scan(el:HTMLTextAreaElement){
  const end=el.selectionStart
  const m=el.value.slice(0,end).match(/(?:^|[\s\u3400-\u9fff，。！？])@([^\s@]*)$/)
  let replaceEnd=end
  while(replaceEnd<el.value.length&&!/[\s@]/.test(el.value[replaceEnd]))replaceEnd++
  menu(m&&end===el.selectionEnd?{start:end-m[1].length-1,end:replaceEnd,q:m[1]}:undefined);index(0)
 }
 function choose(t?:Template){
  remember(t?{id:t.id,version:t.version,count:0}:undefined)
  const at=token?.start
  if(token&&t)setDraft(draft.slice(0,token.start)+draft.slice(token.end))
  menu(undefined);dialog.current?.close()
  requestAnimationFrame(()=>{input.current?.focus();if(at!=null)input.current?.setSelectionRange(at,at)})
 }
 function open(t?:Template){
  form(t);warn('');confirm('');if(dialog.current&&!dialog.current.open)dialog.current.showModal()
 }
 function create(){open({id:'',name:token?.q||'',body:'',version:''})}
 function save(next:Template[]){
  try{localStorage.setItem(library,JSON.stringify(next));list(next);warn('');return true}
  catch{warn('本地存储空间不足，未保存');return false}
 }
 function submit(){
  if(!edit)return
  const name=edit.name.trim()
  if(!name||!edit.body.trim())return warn('请填写名称和内容')
  const latest=load<Template[]>(library,[])
  if(latest.some(t=>t.name.toLowerCase()===name.toLowerCase()&&t.id!==edit.id))return warn('已有同名提示词')
  const t={...edit,name,id:edit.id||crypto.randomUUID(),version:crypto.randomUUID()}
  if(save([t,...latest.filter(x=>x.id!==t.id)])){
   if(token)choose(t)
   else form(undefined)
  }
 }
 function handleKey(e:KeyboardEvent<HTMLTextAreaElement>){
  if(!token||e.nativeEvent.isComposing)return false
  if(e.key==='Escape'){e.preventDefault();e.stopPropagation();menu(undefined);return true}
  if(e.key==='ArrowDown'||e.key==='ArrowUp'){
   e.preventDefault()
   if(rows.length)index((pos+rows.length+(e.key==='ArrowDown'?1:-1))%rows.length)
   return true
  }
  if((e.key==='Enter'||e.key==='Tab')&&!e.shiftKey){
   e.preventDefault();if(rows[pos])choose(rows[pos]);else create()
   return true
  }
  return false
 }
 useEffect(()=>{if(token)input.current?.parentElement?.querySelector('.pt-menu .chosen')?.scrollIntoView({block:'nearest'})},[token,pos])
 const button=(busy:boolean)=><button className={'mode-pill icon-only'+(active?' on':'')} aria-label="提示词" aria-pressed={!!active} disabled={busy} onClick={()=>open()}>
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8M8 9h3m-3 4h8m-8 4h5M18 2q0 4-4 4 4 0 4 4 0-4 4-4-4 0-4-4Z"/></svg>
 </button>
 const bar=(busy:boolean)=><>
 {active&&<div className="pt-chip"><button disabled={busy} onClick={()=>open()}>@{active.name}</button><span>{count%12===0?'本次附加':'再发 '+(12-count%12)+' 条后附加'}</span><button aria-label="停用提示词" disabled={busy} onClick={()=>choose()}>×</button></div>}
 {token&&<div className="pt-menu" onMouseDown={e=>e.preventDefault()}>
 <div>{rows.map((t,i)=><button className={i===pos?'chosen':''} key={t.id} onClick={()=>choose(t)}>@{t.name}</button>)}</div>
 <PromptAction kind="add" onClick={create}/></div>}
 <dialog className="pt-dialog" ref={dialog}
  onPointerDown={e=>{pressedOutside.current=outside(e)}}
  onClick={e=>{
   if(pressedOutside.current&&outside(e)){e.stopPropagation();dismiss()}
   pressedOutside.current=false
  }}
  onCancel={()=>menu(undefined)} onKeyDown={e=>e.stopPropagation()}>
 <div className="pt-head"><b>{edit?(edit.id?'编辑提示词':'新建提示词'):'提示词'}</b>
 {!edit&&<PromptAction kind="add" onClick={create}/>}
 <PromptAction kind="close" onClick={dismiss}/></div>
 {edit?<>
 <label>名称<input autoFocus value={edit.name} onChange={e=>form({...edit,name:e.target.value})} placeholder="例如，影视导演"/></label>
 <label className="pt-body">系统提示词（System Content）<textarea spellCheck={false} value={edit.body} onChange={e=>form({...edit,body:e.target.value})} placeholder="输入或粘贴多行纯文本，保留换行、缩进和 Markdown 标记" onKeyDown={e=>{
  if(e.key==='Tab'&&!e.shiftKey){e.preventDefault();const a=e.currentTarget;a.setRangeText('\t',a.selectionStart,a.selectionEnd,'end');form({...edit,body:a.value})}
 }}/></label>
 <div className="pt-actions"><button onClick={()=>{form(undefined);warn('')}}>取消</button><button className="chosen" onClick={submit}>{token?'保存并使用':'保存'}</button></div>
 </>:<>
 <div className="pt-list">{!all.length&&<p>暂无提示词</p>}
 {all.map(t=><div key={t.id} className={active?.id===t.id?'chosen':''}>
 <button onClick={()=>choose(t)}>{t.name}<small>{active?.id===t.id?'使用中 · ':''}{t.body.slice(0,70)}</small></button>
 <button onClick={()=>open(t)}>编辑</button>
 <button onClick={()=>{
  if(remove!==t.id)return confirm(t.id)
  if(save(load<Template[]>(library,[]).filter(x=>x.id!==t.id))&&active?.id===t.id)remember()
 }}>{remove===t.id?'确认删除':'删除'}</button>
 </div>)}</div></>}
 {error&&<small role="alert">{error}</small>}
 </dialog></>
 return {prepare,button,bar,openChat,scan,handleKey,close:()=>{if(!dialog.current?.open)menu(undefined)}}
}
