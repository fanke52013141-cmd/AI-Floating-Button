// Transparent 112px overlay. Positions are in logical pixels.
window.mountGoldOrb=function(canvas,url){
 const g=canvas.getContext('2d'),img=new Image(),reduce=matchMedia('(prefers-reduced-motion: reduce)')
 img.src=url
 canvas.width=canvas.height=336
 g.scale(3,3)
 let orbs=[],raf,last=0
 const circle=(x,y,r)=>{g.beginPath();g.arc(x,y,Math.max(0,r),0,Math.PI*2)}
 function bead(x,y,r){
  circle(x,y,r);g.fillStyle='#f5b735';g.fill()
  circle(x-r*.22,y-r*.3,r*.47);g.fillStyle='#fff8ce';g.fill()
 }
 function draw(t){
  raf=requestAnimationFrame(draw)
  if(t-last<(orbs.some(b=>b.pop)?15:32))return
  last=t;g.clearRect(0,0,112,112)
  orbs=orbs.filter(b=>!b.pop||t-b.pop<655)
  for(const b of orbs){
   const age=b.pop?t-b.pop:0
   const phase=reduce.matches?0:t*.002+b.seed
   const r=b.r*(b.idle&&!reduce.matches?1+.26*Math.sin(t*.0026):1)*(age<84?1+.085*Math.sin(age/84*Math.PI):1)
   const x=b.idle?59+r:b.x,y=b.y+(reduce.matches?0:1.45*Math.sin(phase))
   const k=Math.min(1,Math.max(0,(age-60)/155))
   g.save();g.translate(x,y)
   if(k<1){
    g.save();circle(0,0,r);g.clip()
    g.fillStyle='rgba(255,222,104,.42)';g.fill()
    if(!b.idle){
     const f=b.level==null ? .47+.095*Math.sin(phase):b.level
     const grad=g.createLinearGradient(0,-r,0,r)
     grad.addColorStop(0,'#ffec88');grad.addColorStop(1,'#ec9c17')
     g.fillStyle=grad;g.beginPath();g.moveTo(-r,r)
     for(let j=-r;j<=r+1;j++)g.lineTo(j,r*(1-2*f)+Math.sin(j*.24+phase*1.9)*1.35)
     g.lineTo(r,r);g.fill()
    }
    if(img.naturalWidth)g.drawImage(img,-1.06*r,-1.06*r,2.12*r,2.12*r)
    circle(0,0,r-.48);g.lineWidth=.95;g.strokeStyle='#dda333';g.stroke()
    if(k>0){
     circle(-r*.39,-r*.44,r*1.65*k)
     g.globalCompositeOperation='destination-out';g.fillStyle='black';g.fill()
     g.globalCompositeOperation='source-over';g.strokeStyle='#fff3b5';g.lineWidth=1.75;g.stroke()
    }
    g.restore()
   }
   if(age>90){
    for(let i=0;i<9;i++){
     let u=(age-90-i*8)/(390+i*15)
     if(u<=0||u>=1)continue
     const a=i*2.399+b.seed,dist=r*(.72+(1-(1-u)**3)*(.52+(i%4)*.19))
     g.globalAlpha=Math.min(1,(1-u)*2.2)
     bead(dist*Math.cos(a),dist*Math.sin(a)+u*u*10-u*4,(1.4+i%3*.5)*(1-u**1.4))
    }
   }
   g.restore()
  }
  if(!orbs.length){cancelAnimationFrame(raf);raf=0}
 }
 return {set(items){
  const next=[]
  for(const b of orbs)if(!items.some(q=>q.id===b.id)&&!b.idle&&!reduce.matches){
   b.pop=b.pop||performance.now();next.push(b)
  }
  items.slice(0,3).forEach((q,i)=>{
   const [x,y,r]=q.idle?[69,84,10]:items.length===1?[56,23,15]:items.length===2?[[37,24,13],[75,24,13]][i]:[[24,29,11.8],[56,17,12.5],[88,29,11.8]][i]
   next.push({...q,x,y,r,seed:i*2.3})
  })
  orbs=next
  if(!raf)raf=requestAnimationFrame(draw)
 },stop(){cancelAnimationFrame(raf)}}
}
