import type {Pack,Slot} from './ipPack'
export type Bounds={x:number,y:number,w:number,h:number,width:number,height:number}
export type Point={x:number,y:number}
export type Scene='chat'|'orb'
export const clamp=(v:number,min:number,max:number)=>Math.max(min,Math.min(max,v))
export function bounds(data:Uint8ClampedArray,width:number,height:number):Bounds{
 let x=width,y=height,r=0,b=0
 for(let i=3;i<data.length;i+=4)if(data[i]>=48){
  const n=i>>2,a=n%width,t=Math.floor(n/width)
  x=Math.min(x,a);y=Math.min(y,t);r=Math.max(r,a);b=Math.max(b,t)
 }
 return {x,y,w:r-x+1,h:b-y+1,width,height}
}
export function pointKey(slot:Slot){
 return slot==='sleep'?'nose':slot==='speak'?'mouth':'head'
}
const num=(v:unknown,d:number,min:number,max:number)=>typeof v==='number'&&Number.isFinite(v)?clamp(v,min,max):d
export function pose(raw:any={}){
 const point=(p:any)=>({x:num(p?.x,.5,0,1),y:num(p?.y,.5,0,1)})
 const shift=(p:any)=>({x:num(p?.x,0,-.45,.45),y:num(p?.y,0,-.35,.35),scale:num(p?.scale??raw?.scale,1,.5,1.5)})
 return {chat:shift(raw?.chat),orb:shift(raw?.orb),bubbleScale:num(raw?.bubbleScale,1,.4,1.7),
 gap:num(raw?.gap,6,0,18),overlap:num(raw?.overlap,3,0,12),
 head:point(raw?.head??{x:.5,y:.08}),mouth:point(raw?.mouth??{x:.5,y:.48}),nose:point(raw?.nose??{x:.5,y:.55})}
}
export type Pose=ReturnType<typeof pose>
export type Side='peek-left'|'peek-right'
export const peekDefaults={size:100,inset:0}
export type Layout=Record<Slot,Pose>&Partial<Record<Side,typeof peekDefaults>>
export function normalize(raw:any,boxes:Pack['boxes']):Layout{
 const get=(k:Slot)=>{
  const box=boxes?.[k],v=pose(raw?.[k])
  if(box)for(const key of ['head','nose','mouth'] as const){
   if(raw?.[k]?.[key]==null)v[key]={x:(box.x+box.w*.5)/box.width,y:(box.y+box.h*(key==='head'?0:v[key].y))/box.height}
  }
  return v
 }
 const edge=(k:Side)=>({size:num(raw?.[k]?.size,100,60,110),inset:num(raw?.[k]?.inset,0,0,24)})
 return {'peek-left':edge('peek-left'),'peek-right':edge('peek-right'),listen:get('listen'),think:get('think'),speak:get('speak'),sleep:get('sleep')}
}
// Anchors use the full source PNG. Offsets use the 96px stage.
export function geometry(pack:Pack,k:Slot,scene:Scene){
 const b=pack.boxes![k],v=pack.layout![k],s=v[scene],chat=scene==='chat',working=!chat&&k==='think'
 // Keep the visible body inside the native orb, reserving space for progress.
 const ideal=Math.min((chat?80:90)/b.w,(chat?68:working?60:85)/b.h)*s.scale
 const ceiling=working?27+v.gap:0
 const factor=Math.min(ideal,(chat?116:96)/b.w,(chat?98:96-ceiling)/b.h)
 const w=b.w*factor,h=b.h*factor
 const left=clamp(48-w/2+s.x*96,chat?-52:0,(chat?107:96)-w)
 const top=chat?Math.min(110,96+v.overlap+s.y*96)-h:
  clamp((working?94-h:48-h/2)+s.y*96,ceiling,96-h)
 const width=b.width*factor,height=b.height*factor
 const image={left:left-b.x*factor,top:top-b.y*factor,width,height}
 const p=v[pointKey(k)]
 const anchor={x:image.left+p.x*width,y:image.top+p.y*height}
 return {image,anchor,left,top,w,h,v}
}
