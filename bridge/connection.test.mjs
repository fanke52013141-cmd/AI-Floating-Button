import {apply} from './index.mjs'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import net from 'node:net'
import assert from 'node:assert/strict'
import {setTimeout as wait} from 'node:timers/promises'

const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'float-qa-'))
process.env.LOCALAPPDATA=tmp
const info=path.join(tmp,'com.deepseek.float','agent-'+process.pid+'.json')
let dispose
const project={id:'test',title:'QA',path:'D:/中文 测试',sessionIds:[]}
async function start(){
 apply({workspaceRegistry:{list:()=>[project]},on:(event,cb)=>{if(event==='dispose')dispose=cb}})
 for(let i=0;i<80&&!fs.existsSync(info);i++)await wait(25)
 const {nonce,pipe}=JSON.parse(fs.readFileSync(info,'utf8'))
 return (op,params={})=>new Promise((resolve,reject)=>{
  const socket=net.connect('\\\\.\\pipe\\'+pipe)
  let data=''
  socket.setEncoding('utf8').on('error',reject).on('data',part=>data+=part).on('end',()=>{
   const r=JSON.parse(data)
   if(r.ok)resolve(r.value);else reject(new Error(r.error))
  })
  socket.write(JSON.stringify({op,nonce,project:project.id,...params})+'\n')
 })
}
try{
 let call=await start()
 assert.equal((await call('list')).protocolVersion,2)
 assert.equal((await call('list')).projects[0].enabled,false)
 await call('enable',{remember:false})
 dispose();call=await start()
 assert.equal((await call('list')).projects[0].enabled,false)
 await call('enable',{remember:true})
 dispose();call=await start()
 assert.equal((await call('list')).projects[0].enabled,true)
 project.path='D:/other'
 assert.equal((await call('list')).projects[0].enabled,false)
 project.path='D:/中文 测试'
 await call('unbind')
 dispose();call=await start()
 assert.equal((await call('list')).projects[0].enabled,false)
 console.log('PASS protocol + temporary binding + persistent binding + path change + unbind')
}finally{
 dispose?.()
 fs.rmSync(tmp,{recursive:true,force:true})
}
