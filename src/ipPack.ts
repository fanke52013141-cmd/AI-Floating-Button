import {bounds,normalize,type Layout,type Bounds} from './layout'
import {strToU8,unzipSync,zipSync} from 'fflate'
import {useSyncExternalStore} from 'react'

export const slots={listen:'倾听',think:'思考',speak:'回复',sleep:'打盹'}
export type Slot=keyof typeof slots
export const keys=Object.keys(slots) as Slot[]
export const peeks=['peek-left','peek-right'] as const
type Asset=Slot|typeof peeks[number]
export type Pack={name:string,accent?:string,layout?:Layout,boxes?:Record<Slot,Bounds>,images:Partial<Record<Asset,string>>}
export const original:Pack={name:'默认形象',images:{}}
export function brief(subject:string,accent:string){
 return `请制作同一个原创 IP 角色的六张独立透明背景 PNG，统一为奶油毛绒风格。请直接交付图片 ZIP。
硬性要求：背景必须是真透明（RGBA、带 Alpha 通道），角色以外像素的 Alpha 为 0，毛绒边缘自然半透明。禁止白底、纯色底、渐变背景、棋盘格假透明、地面、投影、文字和水印。
角色设定：${subject.trim()||'戴蜂蜜色睡帽的小精灵'}。
柔软短绒、圆润轮廓、奶油色系、柔和光照。六张保持同一角色的脸、比例、服装和颜色，分别绘制姿势，不能简单旋转或拉伸。前四张同尺寸正方形，建议 640×640，主体居中，四周留约 10% 透明空间，不裁切。
listen.png  倾听：自然趴着，眼睛睁开，专注看向前方。
think.png   思考：坐着抬眼，手托下巴。
speak.png   回复：坐姿，开心地张嘴说话。
sleep.png   打盹：闭眼侧卧，安静熟睡。
peek-left.png  左侧偷看：从画布左边探头向右看，歪头抿嘴，两只小手扒住左边缘。
peek-right.png  右侧偷看：从画布右边探头向左看，小圆嘴略惊讶，两只小手扒住右边缘。
两张偷看图分别绘制，禁止镜像、裁切其他姿势。竖幅 3:4，仅露出头和小手，贴边一侧紧贴对应画布边界，另一侧轮廓完整。不要画墙、边框或竖线。
只画角色。不要画问号、字母、泡泡、图标或界面元素。界面主题色为 ${accent}，可用于角色配饰，背景必须完全透明。
生成后逐张检查实际图片，按新角色重写 layout.json。以完整 PNG 左上角为原点，向右为 x、向下为 y，分别除以原图宽高，范围 0–1，不能按去掉留白后的尺寸计算。标注打盹的鼻尖、回复的嘴中心和思考的头顶，不能照抄示例坐标。
格式示例 {"listen":{},"sleep":{"nose":{"x":0.6,"y":0.52},"bubbleScale":1},"speak":{"mouth":{"x":0.5,"y":0.48}},"think":{"head":{"x":0.5,"y":0.1},"gap":6}}。各状态可选 chat、orb 对象，内含 scale（0.5–1.5，默认1）、x 和 y（占舞台宽高的偏移比例，默认0）。overlap 为输入框重叠像素，默认3。保留主题色和文件名。peek-left 和 peek-right 分别保留 size（大小百分比，60–110，默认100）和 inset（向屏幕外隐藏的像素，0–24，默认0）。
交付前逐张在深浅两种底色上检查边缘，确认非贴边侧四角或边角透明且角色可见。每张宽高 32–1600 像素，单张不超过 5 MiB。ZIP 根目录只放以上六张同名 PNG、layout.json 和原样保留的 theme.json（内容为 {"accent":"${accent}"}），不要拼图。`
}
export function guide(subject:string,accent:string){
 return 'DeepSeek Float · 奶油毛绒角色包\r\n\r\n在设置 → 形象设计中导入 ZIP，预览后应用。顶栏复用倾听，桌面空闲复用打盹，忙碌复用思考，完成复用回复。应用时同步导入 theme.json 中的主题色。\r\n\r\n复制给 Agent 的指令\r\n\r\n'+brief(subject,accent).replaceAll('\n','\r\n')
}
async function readImage(src:string){
 const image=new Image()
 image.src=src
 await image.decode()
 return image
}
export async function sample(subject:string,accent:string,pack?:Pack){
 const files:Record<string,Uint8Array>={'theme.json':strToU8(JSON.stringify({accent})),'README.txt':strToU8('\uFEFF'+guide(subject,accent))}
 const config=pack?.layout??normalize({sleep:{nose:{x:.42,y:.73}},speak:{mouth:{x:.496,y:.625}},think:{head:{x:.5,y:.1}}},undefined)
 files['layout.json']=strToU8(JSON.stringify(config,null,2))
 for(const k of peeks){
  const response=await fetch(pack?.images[k]||'/'+k+'.png')
  if(!response.ok)throw Error('读取贴边素材失败')
  files[k+'.png']=new Uint8Array(await response.arrayBuffer())
 }
 if(pack?.images.listen){
  for(const k of keys)files[k+'.png']=Uint8Array.from(atob(pack.images[k]!.split(',')[1]),c=>c.charCodeAt(0))
  return zipSync(files,{level:0})
 }
 const sheet=await readImage('/mascot-poses.png')
 const c=document.createElement('canvas')
 c.width=sheet.width/2;c.height=sheet.height/2
 const ctx=c.getContext('2d')!
 for(const [i,key] of ['listen','think','speak','sleep'].entries()){
  ctx.clearRect(0,0,c.width,c.height)
  ctx.drawImage(sheet,(i%2)*c.width,Math.floor(i/2)*c.height,c.width,c.height,4,4,c.width-8,c.height-8)
  const blob=await new Promise<Blob>((resolve,reject)=>c.toBlob(b=>b?resolve(b):reject(Error('示例生成失败'))))
  files[key+'.png']=new Uint8Array(await blob.arrayBuffer())
 }
 return zipSync(files,{level:0})
}
const MB=1024*1024
export async function parsePack(file:File):Promise<Pack>{
 if(file.size>32*MB)throw Error('压缩包超过 32 MiB')
 let total=0,count=0
 const seen=new Set<string>()
 const images:Pack['images']={}
 const raw=unzipSync(new Uint8Array(await file.arrayBuffer()),{filter:e=>{
  if(++count>128)throw Error('文件数量过多')
  const name=e.name.split('/').pop()!
  if(!name||e.name.startsWith('__MACOSX/')||name.startsWith('.'))return false
  if(name==="theme.json"&&e.originalSize>1024)throw Error("主题文件过大")
  if(name==='layout.json'&&e.originalSize>16384)throw Error('定位文件过大')
  if(name!=='layout.json'&&name!=="theme.json"&&![...keys,...peeks].some(k=>k+'.png'===name))return false
  if(seen.has(name))throw Error('文件名重复：'+name)
  seen.add(name)
  total+=e.originalSize
  if(total>32*MB||e.originalSize>5*MB)throw Error('图片过大：'+name)
  return true
 }})
 const boxes={} as Record<Slot,Bounds>
 let layout:unknown
 let totalPixels=0,accent:string|undefined
 for(const [path,bytes] of Object.entries(raw)){
  const name=path.split('/').pop()!
  if(name==='layout.json'){
   try{
    layout=JSON.parse(new TextDecoder().decode(bytes))
    if(!layout||typeof layout!=='object'||Array.isArray(layout))throw Error()
   }catch{throw Error('layout.json 定位格式错误')}
   continue
  }
  if(name==='theme.json'){
   try{
    const value=JSON.parse(new TextDecoder().decode(bytes))?.accent
    if(typeof value!=='string'||!/^#[a-f0-9]{6}$/i.test(value))throw Error()
    accent=value.toLowerCase()
   }catch{throw Error('theme.json 主题色格式错误')}
   continue
  }
  const key=name.slice(0,-4) as Asset
  if(bytes.length<33||![137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v))throw Error('不是 PNG：'+name)
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length)
  const w=view.getUint32(16),h=view.getUint32(20)
  if(Math.min(w,h)<32||Math.max(w,h)>1600)throw Error(name+' 宽高需在 32–1600px')
  if((totalPixels+=w*h)>24000000)throw Error('图片总像素过多，请缩小图片')
  const url=await new Promise<string>((ok,no)=>{
   const r=new FileReader();r.onload=()=>ok(String(r.result));r.onerror=no
   r.readAsDataURL(new Blob([new Uint8Array(bytes)],{type:'image/png'}))
  })
  const img=await readImage(url).catch(()=>{throw Error('图片损坏：'+name)})
  const canvas=document.createElement('canvas')
  canvas.width=w;canvas.height=h
  const ctx=canvas.getContext('2d')!
  ctx.drawImage(img,0,0)
  const pixels=ctx.getImageData(0,0,w,h).data
  let clear=0,visible=0
  for(let n=3;n<pixels.length;n+=4){
   if(pixels[n]===0)clear++
   if(pixels[n]>100)visible++
  }
  const corners=key==='peek-left'?[w-1,w*h-1]:key==='peek-right'?[0,w*(h-1)]:[0,w-1,w*(h-1),w*h-1]
  if(clear<w*h*.02||corners.some(n=>pixels[n*4+3]!==0))
   throw Error(name+' 需要真实透明背景，非贴边的角必须透明')
  if(visible<w*h*.005)throw Error(name+' 没有可见的角色')
  if(key!=="peek-left"&&key!=="peek-right")boxes[key]=bounds(pixels,w,h)
  images[key]=url
 }
 const missing=keys.filter(k=>!images[k])
 if(missing.length)throw Error('缺少角色图：'+missing.map(k=>k+'.png').join('、'))
 return {name:file.name.replace(/\.zip$/i,'').slice(0,48),accent,images,boxes,layout:normalize(layout,boxes)}
}

let active=original
const listeners=new Set<()=>void>()
const subscribe=(f:()=>void)=>{listeners.add(f);return ()=>{listeners.delete(f)}}
export const usePack=()=>useSyncExternalStore(subscribe,()=>active)
function storage(next?:Pack){
 return new Promise<Pack>((resolve,reject)=>{
  const req=indexedDB.open('float-ip',1)
  req.onupgradeneeded=()=>req.result.createObjectStore('packs')
  req.onerror=()=>reject(req.error)
  req.onsuccess=()=>{
   const db=req.result
   const tx=db.transaction('packs',next?'readwrite':'readonly')
   const store=tx.objectStore('packs')
   if(next)store.put(next,'active')
   const get=store.get('active')
   tx.oncomplete=()=>{db.close();resolve(get.result||original)}
   tx.onabort=()=>{db.close();reject(tx.error)}
  }
 })
}
let revision=0
const channel=new BroadcastChannel('float-ip')
async function load(next?:Pack){
 const id=++revision
 const value=await storage(next)
 if(value.images.listen&&!value.boxes){
  const boxes={} as Record<Slot,Bounds>
  for(const k of keys){
   const img=await readImage(value.images[k]!)
   const c=document.createElement('canvas')
   c.width=img.width;c.height=img.height
   const ctx=c.getContext('2d')!
   ctx.drawImage(img,0,0)
   boxes[k]=bounds(ctx.getImageData(0,0,c.width,c.height).data,c.width,c.height)
  }
  value.boxes=boxes;value.layout=normalize(value.layout,boxes)
 }
 if(next)channel.postMessage('update')
 if(id!==revision)return
 active=keys.every(k=>value.images[k])?value:original
 listeners.forEach(f=>f())
}
export const applyPack=(pack:Pack)=>load(pack)
channel.onmessage=()=>void load().catch(()=>{})
void load().catch(()=>{})
