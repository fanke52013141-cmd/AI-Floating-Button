import {tint} from './CreamPalette'
import {PoseEditor} from './PoseEditor'
import type {Slot} from './ipPack'
import {useRef,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import {applyPack,brief,peeks,original,parsePack,sample,slots,usePack,type Pack} from './ipPack'
import './ip.css'

import {ThemePicker,ResetIcon,useTheme} from './ThemePicker'

export function Design({close}:{close:()=>void}){
 const pack=usePack()
 const [editor,edit]=useState<{initial:Pack,start:Slot}>()
 const [pending,preview]=useState<Pack>()
 const [subject,describe]=useState('')
 const [note,say]=useState('')
 const [busy,lock]=useState(false)
 const file=useRef<HTMLInputElement>(null)
 const shown=pending||pack
 const theme=useTheme()
 async function run(fn:()=>Promise<void>){
  lock(true);say('')
  try{await fn()}catch(e){say(e instanceof Error?e.message:String(e))}finally{lock(false)}
 }
 function save(next:Pack){
  void run(async()=>{await applyPack(next);if(next.accent)theme.choose(next.accent);preview(undefined);say(next===original?'已恢复默认形象':'已应用到所有窗口')})
 }
 async function adjust(start:Slot){
  const initial=shown.layout?shown:await parsePack(new File([new Uint8Array(await sample(subject,theme.current))],'默认形象.zip'))
  edit({initial,start})
 }
 if(editor)return <PoseEditor {...editor} busy={busy} note={note} close={()=>edit(undefined)} save={p=>{
  if(pending){preview(p);edit(undefined)}
  else void run(async()=>{await applyPack(p);edit(undefined);say('已保存调整')})
 }}/>
 return <div className="ip-page"  role="dialog" aria-label="形象设计">
  <header><b>形象设计</b><button autoFocus aria-label="关闭形象设计" onClick={close}>×</button></header>
  <div className="ip-content">
   <div className="ip-head"><b>{pending?'待应用 · ': '当前 · '}{shown.name}</b>
    <button className="ip-adjust" title="形象调整" aria-label="形象调整" disabled={busy} onClick={()=>run(()=>adjust('listen'))}>
     <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
      <path d="M9.7 2h4.6l.6 2.6 2 .9 2.4-1.1 2.3 4-2 1.8v3.6l2 1.8-2.3 4-2.4-1.1-2 .9-.6 2.6H9.7l-.6-2.6-2-.9-2.4 1.1-2.3-4 2-1.8v-3.6l-2-1.8 2.3-4 2.4 1.1 2-.9Z"/>
      <circle cx="12" cy="12" r="3.4"/>
     </svg>
    </button>
    {!pending&&<button className="ip-export" aria-label="导出当前形象" title="导出当前形象" disabled={busy} onClick={()=>run(async()=>{
     await invoke('save_ip_sample',await sample(subject,theme.current,pack))
    })}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5"/></svg></button>}
    <button className="ip-reset" title={pending?"取消预览":"恢复角色"} aria-label={pending?"取消预览":"恢复角色"} disabled={busy} onClick={()=>pending?preview(undefined):save(original)}>{pending?'×':<ResetIcon/>}</button></div>
   <div className="ip-poses">{(['listen','think','speak','sleep'] as const).map((key,i)=>{
    const img=shown.images[key]
    return <div key={key}><span style={img?{backgroundImage:'url('+img+')',backgroundSize:'contain'}:{backgroundPosition:(i%2)*100+'% '+Math.floor(i/2)*100+'%'}}/>{slots[key]}</div>
   })}{peeks.map((k,i)=><div key={k} title={shown.images.listen&&!shown.images[k]?'使用内置偷看图':undefined}><span style={{backgroundImage:'url('+(shown.images[k]||'/'+k+'.png')+')',backgroundSize:'contain'}}/>{i?'右侧偷看':'左侧偷看'}</div>)}</div>
   {pending ? (pending.accent && <div className="ip-preview"><span style={{background:tint(pending.accent)}}/>主题色 {pending.accent}</div>) : <>
   <ThemePicker {...theme}/>
   <div className="ip-row"><b className="ip-label">角色设定 · 奶油毛绒</b></div>
   <input type="text" aria-label="角色设定" maxLength={300} placeholder="例如，戴围巾的小橘猫" value={subject} onChange={e=>describe(e.target.value)}/>
   <div className="ip-row">
    <i className="ip-step">2</i><button className="ip-copy" disabled={busy} onClick={()=>run(async()=>{await navigator.clipboard.writeText(brief(subject,theme.current));say('已复制')})}>复制给 Agent</button>
   </div>
   <div className="ip-row"><i className="ip-step">3</i><button disabled={busy} onClick={()=>run(async()=>{
    const data=await sample(subject,theme.current)
    await invoke('save_ip_sample',data)
   })}>下载示例包</button></div>
   </>}
  </div>
  <footer>
   {(busy||note)&&<small role="status">{busy?'正在处理…':note}</small>}
   <input ref={file} type="file" hidden accept=".zip" onChange={e=>{
    const f=e.target.files?.[0];e.target.value=''
    if(f){preview(undefined);void run(async()=>{preview(await parsePack(f));document.querySelector('.ip-content')?.scrollTo(0,0)})}
   }}/>
   <div className="ip-row"><i className="ip-step">4</i><button disabled={busy} onClick={()=>pending?save(pending):file.current?.click()}>{pending?'应用形象':'导入 ZIP'}</button></div>
  </footer>
 </div>
}
