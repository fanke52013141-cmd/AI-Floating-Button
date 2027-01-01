import {useState, useRef, useEffect, type ReactNode} from 'react'
import {createPortal} from 'react-dom'
import {invoke} from '@tauri-apps/api/core'
import './message-tools.css'

type Row={author:string,text:string}
function readRow(el:HTMLElement):Row{
  const user=el.dataset.author==='user'
  const text=Array.from(el.querySelectorAll<HTMLElement>(user?'.msg-attach,.msg-user-text':'.answer-html'))
    .map(n=>n.innerText).join('\n')
  return {author:user?'我':'AI',text}
}

export function MessageTools({role,children}:{role:string,children:ReactNode}){
  const root=useRef<HTMLDivElement>(null)
  const [notice,notify]=useState('')
  const [batch,show]=useState<{rows:Row[],index:number,host:Element}>()
  useEffect(()=>{if(notice){const t=setTimeout(()=>notify(''),1900);return ()=>clearTimeout(t)}},[notice])
  async function copy(){
    try{
      const {text}=readRow(root.current!)
      if(!text.trim())return notify('没有可复制的文字')
      await navigator.clipboard.writeText(text)
      notify('已复制')
    }catch{notify('复制失败，请重试')}
  }
  function share(){
    const node=root.current!
    const host=node.closest('.panel')!
    // Snapshot the visible conversation so polling cannot shift the selection.
    const entries=Array.from(node.closest('.messages')!.querySelectorAll<HTMLElement>(':scope > .message-entry'))
      .map(el=>({el,row:readRow(el)})).filter(e=>e.row.text.trim())
    if(!entries.length)return notify('没有可导出的文字')
    show({rows:entries.map(e=>e.row),index:entries.findIndex(e=>e.el===node),host})
  }
  return <div ref={root} className="message-entry" data-author={role}>
    {children}
    <div className="text-actions">
      <button title="复制纯文本" aria-label="复制纯文本" onClick={copy}><svg viewBox="0 0 24 24"><rect x="8" y="8" width="13" height="13" rx="3"/><path d="M15 5V4a2 2 0 0 0-2-2H5a3 3 0 0 0-3 3v8a2 2 0 0 0 2 2h1"/></svg></button>
      <button title="分享 · 导出 TXT" aria-label="分享并导出" onClick={share}><svg viewBox="0 0 24 24"><path d="M12 15V3m-5 5 5-5 5 5M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7"/></svg></button>
      <span role="status">{notice}</span>
    </div>
    {batch&&createPortal(<ExportList {...batch} close={saved=>{show(undefined);if(saved)notify('已导出 TXT')}}/>,batch.host)}
  </div>
}

function ExportList({rows,index,close}:{rows:Row[],index:number,close:(saved?:boolean)=>void}){
  const [picked,set]=useState(()=>rows.map((_,i)=>i===index))
  const [saving,busy]=useState(false)
  const [error,fail]=useState('')
  const selected=rows.filter((_,i)=>picked[i])
  const initial=useRef<HTMLLabelElement>(null)
  useEffect(()=>{initial.current?.scrollIntoView({block:'center'})},[])
  async function save(){
    busy(true);fail('')
    try{
      const text=selected.map(r=>'【'+r.author+'】\n'+r.text).join('\n\n')
      if(await invoke<boolean>('export_chat_txt',{text}))close(true)
    }catch(e){fail(String(e))}finally{busy(false)}
  }
  return <div className="txt-layer" onClick={()=>!saving&&close()} onKeyDown={e=>{if(e.key==='Escape'){e.stopPropagation();if(!saving)close()}}}>
    <section role="dialog" aria-label="导出对话" onClick={e=>e.stopPropagation()}>
      <header><b>导出对话</b><button autoFocus disabled={saving} aria-label="取消导出" onClick={()=>close()}>×</button></header>
      <div>当前已加载的文字 · 已选 {selected.length} / {rows.length}
        <button disabled={saving} onClick={()=>set(rows.map(()=>selected.length!==rows.length))}>{selected.length===rows.length?'取消全选':'全选'}</button>
      </div>
      <main>{rows.map((r,i)=><label key={i} ref={i===index?initial:null}>
        <input type="checkbox" disabled={saving} checked={picked[i]} onChange={()=>set(p=>p.map((v,n)=>i===n?!v:v))}/>
        <span><b>{r.author}</b>{r.text}</span>
      </label>)}</main>
      {error&&<small role="alert">{error}</small>}
      <button disabled={!selected.length||saving} onClick={save}>{saving?'正在保存…':'导出 TXT'}</button>
    </section>
  </div>
}
