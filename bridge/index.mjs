import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
export const name='float-agent'
export const inject=['workspaceRegistry','typertGateway','connection','sessionController','attachments','modelController']
export function apply(ctx){
 const dir=path.join(process.env.LOCALAPPDATA,'com.deepseek.float')
 fs.mkdirSync(dir,{recursive:true})
 const info=path.join(dir,'agent-'+process.pid+'.json')
 const nonce=randomUUID(),pipe='dsf-'+randomUUID()
 const reg=ctx.workspaceRegistry
 const call=(ns,method,request)=>ctx.typertGateway.invoke({
  peer:ctx.connection.browserPeer,namespace:ns,method,
  args:ns==='fileReferences'?request:ns==='pluginManager'?{options:{}}:ns==='session'&&method==='list'?{_request:{}}:{request},signal:AbortSignal.timeout(20000)
 })
 const refs=new Map()
 const validMime=/^image\/(?:png|jpeg|webp|gif|avif)$/i
 function remember(id,entry){
  const key=JSON.stringify([id,entry.ref?.attachmentId||entry.file,entry.mtime])
  const token=refs.get(key)?.token||randomUUID()
  refs.delete(key);refs.set(key,{...entry,id,token})
  if(refs.size>4000)refs.delete(refs.keys().next().value)
  return {token,name:entry.ref?.name||path.basename(entry.file),width:entry.ref?.width,height:entry.ref?.height}
 }
 async function localImage(w,src){
  if(!w.path||/^(?:https?:|data:|\/\/|\\\\)/i.test(src))return
  try{
   const root=await fs.promises.realpath(w.path)
   const location=decodeURIComponent(src.replace(/^file:\/\/\/(?=[a-z]:)/i,''))
   const file=await fs.promises.realpath(path.resolve(root,location))
   const rel=path.relative(root,file)
   if(path.isAbsolute(rel)||rel.split(path.sep).some(x=>x.startsWith('.')))return
   const ext=path.extname(file).slice(1).toLowerCase()
   const mime='image/'+(ext==='jpg'?'jpeg':ext)
   if(!validMime.test(mime))return
   const st=await fs.promises.stat(file)
   if(st.isFile())return {file,mime,mtime:st.mtimeMs,bytes:st.size}
  }catch{}
 }
 async function readPicture(w,id,token){
  const item=Array.from(refs.values()).find(x=>x.id===id&&x.token===token)
  if(!item)throw Error('请刷新会话')
  if((item.ref?.bytes??item.bytes)>11*1024*1024)throw Error('图片超过 11 MB，请在 Harness 查看')
  let bytes
  if(item.ref)bytes=(await ctx.attachments.readImage(item.ref)).data
  else{
   const current=await localImage(w,item.file)
   if(!current||current.file!==item.file||current.mtime!==item.mtime||current.bytes!==item.bytes)throw Error('图片已移动或更新')
   bytes=await fs.promises.readFile(item.file)
  }
  return 'data:'+(item.ref?.mediaType||item.mime)+';base64,'+Buffer.from(bytes).toString('base64')
 }
 const grants=path.join(dir,'bridge','grants.json')
 const grantKey=w=>JSON.stringify([w.id,w.path??reg.environments?.mainDirectory(w.defaultEnvironmentId)??''])
 const remembered=new Set()
 try{for(const k of JSON.parse(fs.readFileSync(grants,'utf8')))if(typeof k==='string')remembered.add(k)}catch{}
 const persist=()=>{
  fs.mkdirSync(path.dirname(grants),{recursive:true})
  const tmp=grants+'.'+randomUUID()
  fs.writeFileSync(tmp,JSON.stringify([...remembered]))
  fs.renameSync(tmp,grants)
 }
 const allowed=new Set()
 const enabled=w=>allowed.has(w.id)||remembered.has(grantKey(w))
 const pending=new Set()
 const list=()=>reg.list().map(w=>({id:w.id,name:w.title,path:w.path??reg.environments?.mainDirectory(w.defaultEnvironmentId)??"",enabled:enabled(w),
  sessions:enabled(w)?w.sessionIds.filter(id=>!reg.archivedSessionIds.includes(id)):[]}))
 async function dispatch(q){
  if(q.nonce!==nonce)throw Error('请重新连接')
  if(q.op==='models'){
   const {groups}=await ctx.modelController.catalog()
   return groups.flatMap(g=>g.models.map(m=>({provider:g.id,model:m.id,label:m.name||m.id,source:g.name||g.id})))
  }
  if(q.op==='unbind'){refs.clear();allowed.clear();remembered.clear();persist();return true}
  if(q.op==='list'){
   const projects=list(),ids=new Set(projects.flatMap(p=>p.sessions))
   const rows=ids.size?(await call('session','list',{})).items:[]
   return {protocolVersion:2,pluginVersion:"0.3.0",capabilities:["models","projects","history","skills","images","send","cancel"],agentSettings:true,projects,rows:rows.filter(r=>ids.has(r.sessionId)).map(r=>({sessionId:r.sessionId,title:r.title||r.metadata?.title||r.projections?.values?.title||'新对话',running:r.running,updated:r.updatedAt}))}
  }
  if(q.op==='add'){
   if(!path.isAbsolute(q.path)||!fs.statSync(q.path).isDirectory())throw Error('请选择有效目录')
   const r=await call('workspace','create',{path:q.path})
   return r.workspace.workspaceId
  }
  const w=list().find(w=>w.id===q.project)
  if(!w)throw Error('找不到该项目')
  if(q.op==='enable'){
   if(q.remember&&w.path){remembered.add(grantKey(w));persist()}
   allowed.add(w.id);return true}
  if(!w.enabled)throw Error('请先授权此项目')
  if(q.op==='create'){
   const r=await call('session','create',{workspaceId:w.id})
   return r.sessionId
  }
  const id=q.id
  if(!w.sessions.includes(id))throw Error('会话已被移除、归档或不属于此项目')
  if(q.op==='image')return readPicture(w,id,q.token)
  if(q.op==='skills'){
   const {skills}=await call('skills','list',{sessionId:id})
   return skills.map(({name,description,modelInvocable})=>({name,description,modelInvocable}))
  }
  if(q.op==='files'){
   const query=String(q.query||'').slice(0,300)
   const files=await call('fileReferences','list',{agentId:id,query})
   return files.filter(f=>!/[\x00-\x1f"]/.test(f.path)).slice(0,100).map(f=>{
    const name=f.path+(f.kind==='directory'?'/':'')
    return {name,value:/\s/.test(name)?'@"'+name+'"':'@'+name}
   })
  }
  if(q.op==='plugins'){
   const bundles=await call('pluginManager','listBundles',{})
   const label=t=>typeof t==='string'?t:t?.['zh-CN']||t?.zh||t?.en||''
   return bundles.filter(b=>b.installed&&/^(?:@[\w.-]+\/)?[\w.-]+$/.test(b.name)).map(b=>{
    const name=String(label(b.meta?.title)||b.name).replace(/[\[\]\\\r\n]/g,'')
    return {name,description:b.name,value:'@['+name+'](dsh-plugin:'+b.name+')'}
   })
  }
  if(q.op==='history'){
   const r=await call('session','events',{address:{kind:'session',sessionId:id},maxMessages:Math.min(500,Math.max(10,Number(q.limit)||50))})
   const messages=[]
   let active=false
   for(const {event:e} of r.records){
    if(!e)continue
    const data=e.data||{}
    if(e.type==='turn/start')active=true
    if(e.type==='turn/end'){
     active=false
     if(data.reason?.kind==='error')messages.push({role:'error',text:String(data.reason.error?.message||'任务失败').slice(0,400)})
    }
    if(e.type==='user/message'&&data.source?.kind!=='user')continue
    if(!['user/message','assistant/message','tool/result'].includes(e.type))continue
    const m=data.message||data
    const tool=e.type==='tool/result'
    const parts=Array.isArray(m.content)?m.content:[]
    const images=[]
    for(const c of parts){
     const ref=c?.attachment
     if((c?.type==='image'||c?.type==='attachment')&&ref?.attachmentId&&validMime.test(ref.mediaType))
      images.push(remember(id,{ref}))
    }
    const text=tool?'':typeof m.content==='string'?m.content:parts.filter(c=>c?.type==='text').map(c=>c.text).join('\n')
    let rendered=text
    for(const match of Array.from(text.matchAll(/!\[[^\]\n]*\]\(([^)\n]+)\)/g)).slice(0,15)){
     const pic=await localImage(w,match[1].replace(/^<|>$/g,''))
     if(!pic)continue
     images.push(remember(id,pic))
     rendered=rendered.replace(match[0],'')
    }
    if(text||images.length)messages.push({role:tool?'assistant':e.type.split('/')[0],text:rendered,images})
   }
   return {messages,active,more:r.hasMore}
  }
  if(q.op==='cancel')return await call('session','cancel',{sessionId:id})??true
  if(q.op!=='send'||typeof q.text!=='string'||!q.text.trim())throw Error('无效操作')
  if(pending.has(id))throw Error('正在发送，请稍候')
  pending.add(id)
  try{
   // Follow the bound session's existing Harness permission preset. Never escalate here.
   const {agent}=await ctx.sessionController.resolveAgent(id)
   if(!agent)throw Error('无法恢复此会话')
   if(q.selection){
    const {provider,model}=q.selection
    if(typeof provider!=='string'||typeof model!=='string')throw Error('请重新选择模型')
    const current=agent.model.current()
    if(current?.provider!==provider||current?.model!==model){
     await call('session','selectModel',{sessionId:id,provider,model})
    }
   }
   const latest=list().find(x=>x.id===w.id)
   if(!latest?.enabled||!latest?.sessions.includes(id))throw Error('项目已解除绑定或会话已被移除、归档')
   return await call('session','prompt',{sessionId:id,requestId:randomUUID(),mode:'queue',content:[{type:'text',text:q.text}]})??true}
  finally{pending.delete(id)}
 }
 const server=net.createServer(socket=>{
  socket.on('error',()=>{});socket.setTimeout(30000,()=>socket.destroy())
  let data='',done=false
  socket.setEncoding('utf8')
  socket.on('data',async part=>{
   if(done)return
   data+=part
   if(data.length>1000000)return socket.destroy()
   if(!data.includes('\n'))return
   done=true
   try{socket.end(JSON.stringify({ok:true,value:await dispatch(JSON.parse(data))}))}
   catch(e){socket.end(JSON.stringify({ok:false,error:String(e.message||e).slice(0,300)}))}
  })
 })
 server.on('error',()=>{})
 server.listen('\\\\.\\pipe\\'+pipe,()=>fs.writeFileSync(info,JSON.stringify({pipe,nonce})))
 ctx.on('dispose',()=>{server.close();fs.rmSync(info,{force:true})})
}
