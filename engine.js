/* When You're the Target: the game engine shared by every scenario page.

   A page loads this file at the end of its <body>, after the game markup
   (#cv, #dt, #db, #do, #feed, #goto, #phbtn, #deb...), then calls
   TargetGame.run(scenario). The engine owns the state, the clock, the dialog
   panel, the phone feed, movement, drawing and input. The scenario supplies
   the story:

     hour          clock hour when st.t is 0 (st.t counts minutes)
     start         {x,y}: where the player stands at the start
     objects       map objects; those with an id can be visited, and need
                   l (label) and go (button text, e.g. "Talk to Sami")
     wall(x,y)     true where a tile is wall
     state()       the scenario's own starting state, merged over the
                   engine's (t, pressure, f, done, log...)
     hud()         fills the scenario's own HUD fields
     objective()   the objective line while the game is being played
     minute()      runs once per minute of game time (timed events)
     interact(id)  opens an object, or "phone"
     extra()       options added to every idle dialog (e.g. "End the exercise")
     idle()        [title, body] when the player isn't next to anything
     wrapUp()      optional: return true after showing a dialog that must
                   take over before the idle dialog (e.g. the end)
     floor(x,y,P)  floor colour of a tile; P is the palette
     decor(P,T)    draws fixed details (windows, doors, rugs); T is tile size
     drawObject(o,x,y,w,h,p,P,T)  draws one map object in pixels
     briefing      [title, body] shown before the game starts
     begin()       runs when the player presses Start; it sets st.phase

   Phases: the engine uses "intro" (briefing) and "end" (debrief). Anything
   else, chosen by the scenario, counts as being played. */
"use strict";
const TargetGame=(()=>{
const W=20,H=13;
const $=id=>document.getElementById(id);
/* One state object for the whole page. start() empties and refills it, so a
   scenario can keep a reference to it. */
const st={};
const cv=$("cv"),cx=cv.getContext("2d");
let G,OBJ,HOT,blocked,T=32;

/* ---------- map ---------- */
const inRect=(o,x,y)=>x>=o.x&&x<o.x+o.w&&y>=o.y&&y<o.y+o.h;
const adjTiles=o=>{const r=[];for(let y=o.y-1;y<=o.y+o.h;y++)for(let x=o.x-1;x<=o.x+o.w;x++){if(x<0||y<0||x>=W||y>=H||blocked[y][x])continue;const ortho=(x>=o.x&&x<o.x+o.w)||(y>=o.y&&y<o.y+o.h);if(ortho)r.push([x,y])}return r};
function bfs(sx,sy,goals){
  const key=(x,y)=>y*W+x,goal=new Set(goals.map(g=>key(g[0],g[1])));
  const prev=new Map([[key(sx,sy),null]]),q=[[sx,sy]];
  while(q.length){const [x,y]=q.shift();if(goal.has(key(x,y))){const p=[];let k=key(x,y);while(k!==key(sx,sy)){p.unshift([k%W,Math.floor(k/W)]);k=prev.get(k)}return p}
    for(const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1]]){const nx=x+dx,ny=y+dy;if(nx<0||ny<0||nx>=W||ny>=H||blocked[ny][nx]||prev.has(key(nx,ny)))continue;prev.set(key(nx,ny),key(x,y));q.push([nx,ny])}}
  return null;
}

/* ---------- state ---------- */
const live=()=>st.phase!=="intro"&&st.phase!=="end";
const fmt=t=>{const h=G.hour+Math.floor(t/60),m=t%60;return h+":"+String(m).padStart(2,"0")};
function reset(){
  for(const k of Object.keys(st))delete st[k];
  const s=G.start;
  Object.assign(st,{t:0,phase:"intro",f:{},done:{},log:[],pressure:0,unread:0,fired:{},queue:[],modal:false,px:s.x,py:s.y,dx:s.x,dy:s.y,path:[],steps:0,then:null},G.state());
}

/* ---------- UI helpers ---------- */
function hud(){
  $("clock").textContent=fmt(st.t);
  G.hud?.();
  $("dots").innerHTML=[0,1,2,3,4].map(i=>`<i class="${i<st.pressure?"on":""}"></i>`).join("");
  const b=$("badge");b.hidden=!st.unread;b.textContent=st.unread;
  $("objective").textContent=st.phase==="intro"?"Read the briefing to start.":st.phase==="end"?"Exercise over. Your debrief is below the game.":G.objective();
}
let toastT;
function toast(s){$("toast").textContent=s;clearTimeout(toastT);toastT=setTimeout(()=>$("toast").textContent="",5000)}
function wave(seed){let s=seed,h="";for(let i=0;i<24;i++){s=s*16807%2147483647;h+=`<i style="height:${5+s%15}px"></i>`}return h}
/* A phone message. m.f: sender, m.x: text (HTML), m.k: "you", "sys" or "call",
   m.bad: from the attacker, m.v: voice message. Calls don't count as unread. */
function msg(m){
  const d=document.createElement("div"),t=fmt(st.t);
  if(m.k==="sys"){d.className="m sys";d.textContent=t+" · "+m.x}
  else if(m.k==="you"){d.className="m you";d.innerHTML=`${m.x}<span class="t">${t}</span>`}
  else{d.className="m";d.innerHTML=`<span class="f${m.bad?" x":""}">${m.f}${m.v?" · voice message":m.k==="call"?" · call":""}</span>${m.v?`<div class="wave">${wave(m.x.length)}</div><span style="font-size:13px;color:var(--soft)">Transcript: </span>`:""}${m.x}<span class="t">${t}</span>`;if(m.k!=="call"){st.unread++;toast("New message from "+m.f)}}
  $("feed").appendChild(d);$("feed").scrollTop=$("feed").scrollHeight;hud();
}
function log(s){st.log.push([fmt(st.t),s])}
function press(n){st.pressure=Math.max(0,Math.min(5,st.pressure+n));hud()}
const motion=()=>matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth";

/* The dialog panel. Each option: l (label, HTML), f (what it does), c (minutes
   it costs, added after f runs), main (highlighted). A modal dialog stops the
   player walking away until they choose. */
function show(title,body,opts,modal){
  st.modal=!!modal;$("dt").textContent=title;$("db").innerHTML=body;
  $("do").innerHTML=opts.map((o,i)=>`<button class="c${o.main?" main":""}" data-i="${i}"><span>${o.l}</span>${o.c?`<span class="cost">${o.c} min</span>`:""}</button>`).join("");
  $("do").querySelectorAll("button").forEach(b=>b.onclick=()=>{const o=opts[+b.dataset.i];st.modal=false;o.f&&o.f();if(o.c)advance(o.c);hud();if(!o.f)idle()});
}
const res=(body,title)=>show(title||"",body,[{l:"Continue",main:1,f:idle}]);
/* Back to walking around: first any queued event, then the scenario's own
   check, then whatever the player is standing next to. */
function idle(){
  if(!live())return;
  if(st.queue.length){st.queue.shift()();return}
  if(G.wrapUp?.())return;
  const near=nearHot(),more=G.extra();
  if(near){show(near.l,"<p>Press E, or use the button below.</p>",[{l:near.go,main:1,f:()=>interact(near.id)}].concat(more));return}
  const [title,body]=G.idle();show(title,body,more);
}
function interrupt(fn){st.queue.push(fn)}
function interact(id){if(live())G.interact(id)}

/* ---------- time ---------- */
function advance(n){
  for(let i=0;i<n&&live();i++){st.t++;G.minute()}
  hud();
}
function once(k){if(st.fired[k])return false;st.fired[k]=1;return true}

/* ---------- end & debrief ---------- */
/* build() returns the debrief's HTML; end it with pathColumn(title). */
function end(build){
  if(st.phase==="end")return;
  st.phase="end";st.path=[];hud();
  $("debw").innerHTML=build();
  $("deb").classList.add("on");$("again").onclick=again;
  show("Exercise over","<p>Your debrief is just below the game.</p>",[{l:"Go to the debrief",main:1,f:()=>$("deb").scrollIntoView({behavior:motion()})},{l:"Play again",f:again}]);
  $("deb").scrollIntoView({behavior:motion()});
}
function again(){$("deb").classList.remove("on");start()}
const pathColumn=title=>`<div><h3>${title}</h3><ul class="log">${st.log.map(l=>`<li><span>${l[0]}</span>${l[1]}</li>`).join("")}</ul><p><button class="c main" id="again" style="margin-top:16px">Play again and try another path</button></p></div>`;

/* ---------- movement ---------- */
function nearHot(){return HOT.find(o=>adjTiles(o).some(([x,y])=>x===st.px&&y===st.py))}
function stepTo(x,y){
  st.px=x;st.py=y;st.steps++;
  if(st.steps%5===0&&live())advance(1);
}
function tryMove(dx,dy){
  if(st.modal||!live())return;
  const nx=st.px+dx,ny=st.py+dy;st.path=[];
  if(nx<0||ny<0||nx>=W||ny>=H||blocked[ny][nx])return;
  stepTo(nx,ny);arrive();
}
function arrive(){const n=nearHot();if(st.queue.length&&!st.modal){idle();return}if(n&&!st.modal)interact(n.id);else if(!st.modal&&!n)idle()}
function walkTo(goals,then){
  if(st.modal||!live())return;
  if(goals.some(([x,y])=>x===st.px&&y===st.py)){then&&then();return}
  const p=bfs(st.px,st.py,goals);if(!p)return;st.path=p;st.then=then;
}
function goHot(o){walkTo(adjTiles(o),()=>interact(o.id))}
let lastStep=0;
function tick(ts){
  if(st.path.length&&ts-lastStep>95){lastStep=ts;const [x,y]=st.path.shift();stepTo(x,y);
    if(st.queue.length&&!st.modal){st.path=[];idle()}
    else if(!st.path.length){const th=st.then;st.then=null;th?th():arrive()}}
  const k=matchMedia("(prefers-reduced-motion: reduce)").matches?1:.35;
  st.dx+=(st.px-st.dx)*k;st.dy+=(st.py-st.dy)*k;
  draw();requestAnimationFrame(tick);
}

/* ---------- drawing ---------- */
function dark(){const a=document.documentElement.dataset.theme;return a?a==="dark":matchMedia("(prefers-color-scheme: dark)").matches}
function pal(){return dark()?{floor:"#20352b",floor2:"#263f33",tile:"#1b2e25",wall:"#0a1611",wood:"#6b5a3c",woodE:"#4d4029",metal:"#3f5148",ink:"#e8efe9",label:"#0e1c16",cork:"#7a5a35"}:{floor:"#e4ebe5",floor2:"#eef2ec",tile:"#d9e3dc",wall:"#1A3A2E",wood:"#d8c39a",woodE:"#b49a6a",metal:"#9aa8a1",ink:"#14231d",label:"#ffffff",cork:"#c79a5f"}}
function resize(){
  const box=$("mapbox"),avail=box.clientWidth-20;T=Math.max(14,Math.min(46,Math.floor(avail/W)));
  const d=devicePixelRatio||1;cv.style.width=T*W+"px";cv.style.height=T*H+"px";cv.width=T*W*d;cv.height=T*H*d;cx.setTransform(d,0,0,d,0,0);
}
function rr(x,y,w,h,r,fill,stroke){cx.beginPath();cx.roundRect(x,y,w,h,r);if(fill){cx.fillStyle=fill;cx.fill()}if(stroke){cx.strokeStyle=stroke;cx.lineWidth=Math.max(1,T/16);cx.stroke()}}
function person(tx,ty,col,hair){const x=(tx+.5)*T,y=(ty+.5)*T;
  cx.fillStyle="rgba(0,0,0,.18)";cx.beginPath();cx.ellipse(x,y+T*.34,T*.32,T*.1,0,0,7);cx.fill();
  rr(x-T*.3,y-T*.05,T*.6,T*.42,T*.18,col);
  cx.fillStyle="#e9c9a8";cx.beginPath();cx.arc(x,y-T*.18,T*.2,0,7);cx.fill();
  cx.fillStyle=hair;cx.beginPath();cx.arc(x,y-T*.24,T*.2,Math.PI,0);cx.fill();}
function draw(){
  const P=pal(),near=st.phase==="end"?null:nearHot();
  cx.clearRect(0,0,T*W,T*H);
  for(let y=0;y<H;y++)for(let x=0;x<W;x++){cx.fillStyle=G.wall(x,y)?P.wall:G.floor(x,y,P);cx.fillRect(x*T,y*T,T+.5,T+.5)}
  G.decor(P,T);
  for(const o of OBJ)G.drawObject(o,o.x*T,o.y*T,o.w*T,o.h*T,T*.08,P,T);
  if(near){cx.strokeStyle="#D4A843";cx.lineWidth=Math.max(2,T/10);cx.beginPath();cx.roundRect(near.x*T+1,near.y*T+1,near.w*T-2,near.h*T-2,T*.15);cx.stroke()}
  person(st.dx,st.dy,"#2E8B6A","#6b3f22");
  cx.fillStyle="#D4A843";cx.beginPath();cx.arc((st.dx+.5)*T,(st.dy+.5)*T+T*.2,T*.06+1,0,7);cx.fill();
  const showAll=T>=32;cx.font=`600 13px Poppins, system-ui, sans-serif`;cx.textBaseline="middle";
  for(const o of HOT){if(!showAll&&o!==near)continue;const tw=cx.measureText(o.l).width+12;let lx=o.x*T+o.w*T/2-tw/2,ly=o.y*T-2-9;
    if(ly<2)ly=(o.y+o.h)*T+2;lx=Math.max(2,Math.min(T*W-tw-2,lx));
    rr(lx,ly,tw,18,9,o===near?"#D4A843":P.label);cx.fillStyle=o===near?"#1a1a12":P.ink;cx.fillText(o.l,lx+6,ly+9.5)}
}

/* ---------- input ---------- */
const keys={ArrowUp:[0,-1],ArrowDown:[0,1],ArrowLeft:[-1,0],ArrowRight:[1,0],w:[0,-1],s:[0,1],a:[-1,0],d:[1,0],W:[0,-1],S:[0,1],A:[-1,0],D:[1,0]};
function bindInput(){
  document.addEventListener("keydown",e=>{
    const tag=(document.activeElement||{}).tagName;if(tag==="INPUT"||tag==="TEXTAREA")return;
    const onGame=document.activeElement===cv||document.activeElement===document.body;
    if(keys[e.key]&&onGame){e.preventDefault();tryMove(...keys[e.key])}
    else if((e.key==="e"||e.key==="E"||(e.key===" "&&onGame))&&!st.modal){const n=nearHot();if(n){e.preventDefault();interact(n.id)}}
  });
  cv.addEventListener("click",e=>{
    const r=cv.getBoundingClientRect(),x=Math.floor((e.clientX-r.left)/T),y=Math.floor((e.clientY-r.top)/T);
    const o=HOT.find(h=>inRect(h,x,y));
    if(o)goHot(o);else if(x>=0&&y>=0&&x<W&&y<H&&!blocked[y][x])walkTo([[x,y]]);
    focusMap();
  });
  $("phbtn").onclick=()=>{if(live()&&!st.modal)interact("phone")};
  $("goto").innerHTML="<p>Go to:</p>"+HOT.map(o=>`<button data-id="${o.id}">${o.l}</button>`).join("");
  $("goto").querySelectorAll("button").forEach(b=>b.onclick=()=>goHot(HOT.find(o=>o.id===b.dataset.id)));
}
const focusMap=()=>cv.focus({preventScroll:true});

/* ---------- start ---------- */
function start(){
  reset();$("feed").innerHTML="";hud();resize();
  show(G.briefing[0],G.briefing[1],[{l:"Start",main:1,f:()=>{G.begin();focusMap()}}]);
}
/* On GitHub Pages, link to the repository and its issues */
function linkRepo(){
  const host=location.hostname.match(/^([\w-]+)\.github\.io$/),repo=location.pathname.split("/")[1];
  if(host&&repo){const url=`https://github.com/${host[1]}/${repo}`,a=$("repo").querySelectorAll("a");$("repo").hidden=false;a[0].href=url;a[1].href=url+"/issues/new"}
}
function run(scenario){
  G=scenario;OBJ=G.objects;HOT=OBJ.filter(o=>o.id);
  blocked=[];
  for(let y=0;y<H;y++){blocked.push([]);for(let x=0;x<W;x++)blocked[y].push(G.wall(x,y))}
  OBJ.forEach(o=>{for(let y=o.y;y<o.y+o.h;y++)for(let x=o.x;x<o.x+o.w;x++)blocked[y][x]=true});
  new ResizeObserver(resize).observe($("mapbox"));
  bindInput();start();requestAnimationFrame(tick);linkRepo();
}

return {W,H,st,$,fmt,show,res,idle,msg,toast,log,press,once,interrupt,hud,end,pathColumn,focusMap,cx,rr,person,dark,run};
})();
