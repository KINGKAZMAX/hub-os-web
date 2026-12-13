'use strict';
const $=s=>document.querySelector(s);
const ui=$('#player'), cover=$('#cover'), statusLabel=$('#status'), screen=$('canvas'), dialog=$('dialog');
const ctx=screen.getContext('2d',{alpha:false});
let controller=matchMedia('(pointer:coarse)').matches || navigator.maxTouchPoints>0;
let connection, session, live=false, waiting=false, reconnects=0, beat, timer, retryTimer, latency=0;
let audio, volume, sound=false, scheduled=0, painted=0, gamepad=0, lastSent=0;
const touches=new Map(), pressed=new Map();
const inputs={ArrowUp:0,KeyW:0,ArrowDown:1,KeyS:1,ArrowLeft:2,KeyA:2,ArrowRight:3,KeyD:3,KeyZ:4,KeyJ:4,Space:4,KeyX:5,KeyK:5,ShiftLeft:5,ShiftRight:5,Escape:5,KeyF:6,KeyL:6,Enter:7,NumpadEnter:7,KeyQ:8,KeyC:8,KeyE:9,KeyV:9,KeyM:10,KeyR:11,Backspace:11};
const buttons=[...document.querySelectorAll('button[data-bit]')];
const local=location.hostname==='127.0.0.1'||location.hostname==='localhost';
const activeWide=()=>ui.classList.contains('wide');
function layout(){
 ui.classList.toggle('touch',controller);
 $('#controls').setAttribute('aria-pressed',controller);
 const w=ui.clientWidth,h=ui.clientHeight,land=w>h&&h<=600, pad=controller&&live;
 const padHeight=pad&&!land?Math.min(w*.53,278)+(w<=720?16:24):0;
 const reserved=(activeWide()?0:$('header').offsetHeight+$('footer').offsetHeight)+padHeight;
 const available=Math.min((land&&pad)?w*.60:w-(land?0:24),Math.max(160,(h-reserved-(land?0:18)))*1.5);
 let width=available;
 const scale=window.devicePixelRatio||1, ratio=Math.floor(available*scale/240);
 if(live && ratio>=2 && !activeWide() && ratio*240/scale>available*.84)width=ratio*240/scale;
 if(!live)width=Math.min(800,available);
 ui.style.setProperty('--frame',Math.max(200,Math.floor(width))+'px');
}
function display(phase,title,text='',label=''){
 live=phase==='playing';waiting=phase==='loading';
 ui.classList.toggle('playing',live);ui.classList.toggle('loading',waiting);
 statusLabel.textContent=live?'已连接':waiting?'连接中':phase==='pair'?'等待连接':'已断开';
 cover.hidden=live; $('form').hidden=phase!=='pair';
 $('h1').textContent=title||'';$('#note').textContent=text;
 $('#retry').hidden=!label;$('#retry').textContent=label;
 if(!live)$('#latency').textContent='';
 layout();
}
function decode(value){
 const pair=value.trim().split('#').pop().split('.');
 if(pair.length!==2||!(/^[A-Za-z0-9_-]{32}$/.test(pair[1])))return null;
 const [slug,key]=pair;
 if(local && slug==='local')return {url:'ws://'+location.host+'/stream',key};
 if(!/^(?=.{4,80}$)[a-z0-9]+(?:-[a-z0-9]+)+$/.test(slug))return null;
 return {url:'wss://'+slug+'.trycloudflare.com/stream',key};
}
function post(value){if(connection?.readyState===WebSocket.OPEN)connection.send(JSON.stringify(value))}
async function proof(secret,nonce){
 const enc=new TextEncoder();
 const key=await crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
 const sig=new Uint8Array(await crypto.subtle.sign('HMAC',key,enc.encode(nonce)));
 return Array.from(sig,n=>n.toString(16).padStart(2,'0')).join('');
}
function sendInput(repeat=false){
 let flags=gamepad;
 for(const b of [...pressed.values(),...touches.values()])flags|=b;
 if(flags===lastSent && !repeat)return;
 buttons.forEach(b=>b.classList.toggle('down',!!(flags&(1<<Number(b.dataset.bit)))));
 lastSent=flags;if(live)post(flags);
}
function release(){pressed.clear();touches.clear();gamepad=0;sendInput()}
function abort(){
 clearTimeout(retryTimer);clearTimeout(timer);clearInterval(beat);release();
 const old=connection;connection=null;old?.close();scheduled=0;
}
function retry(code){
 const wasLive=live;
 abort();
 if(code===4003||code===4009||code===4010){
  if(code===4003) return display('pair','连接码已失效','请使用主机生成的最新链接。');
  if(code===4009)return display('idle','游戏正在使用中','请先关闭另一个正在游玩的窗口。','重试');
  return display('idle','会话已暂停','长时间没有操作，已断开连接。','重新连接');
 }
 if(wasLive)reconnects=0;
 if(reconnects++<2){
  display('loading','正在重新连接','正在尝试恢复游戏画面…');
  retryTimer=setTimeout(connect,1400*reconnects);
 }else display('idle','暂时连不上主机','请确认主机已开启，并使用最新的专属链接。','重新连接');
}
function connect(){
 if(!session)return;
 abort();painted=0;latency=0;
 display('loading','正在连接','正在连接游戏主机…');
 const sock=connection=new WebSocket(session.url);sock.binaryType='arraybuffer';
 timer=setTimeout(()=>{if(connection===sock)retry(0)},23000);
 let order=0,lastPong=Date.now();
 sock.onclose=e=>{if(connection===sock)retry(e.code)};
 sock.onmessage=async e=>{
  if(sock!==connection)return;
  try{
   if(typeof e.data==='string'){
    const data=JSON.parse(e.data);
    if(data.nonce){
     const value=await proof(session.key,data.nonce);
     if(sock===connection)post({proof:value});
    }else if(data.status==='loading'){
     display('loading','正在启动 Hub OS','首次加载可能需要几十秒，请保持页面开启。');
     clearTimeout(timer);timer=setTimeout(()=>{if(connection===sock&&!live)retry(0)},60000);
     clearInterval(beat);lastPong=Date.now();
     const tick=()=>{
      if(Date.now()-lastPong>12000)return retry(0);
      post({ping:Date.now(),rtt:latency});
      if(lastSent)sendInput(true);
     };
     beat=setInterval(tick,470);tick();
     if(sound)post('sound');
    }else if(data.pong){
     lastPong=Date.now();latency=Math.max(1,Math.round(lastPong-data.pong));
     $('#latency').textContent=latency+' ms';
    }else if(data.status==='ended'||data.status==='error'){
     abort();
     display('idle',data.status==='error'?'画面传输中断':'游戏已关闭','可重新启动这次游戏。','重新启动');
    }
    return;
   }
   const kind=new Uint8Array(e.data,0,1)[0];
   if(kind===2){if(sound&&live)playSamples(e.data);return}
   if(kind!==1)return;
   post('ack');
   if(!live && e.data.byteLength<120)return;
   const sequence=++order;
   const blob=new Blob([new Uint8Array(e.data,1)],{type:'image/webp'});
   const bitmap=await createImageBitmap(blob);
   if(sock===connection && sequence>painted){
    ctx.drawImage(bitmap,0,0);painted=sequence;
    if(!live){
     clearTimeout(timer);reconnects=0;display('playing');screen.focus({preventScroll:true});
    }
   }
   bitmap.close();
  }catch(err){if(sock===connection){abort();display('idle','浏览器连接失败','请在新版 Chrome 或 Safari 中重新打开。','重试')}}
 };
}
function pair(link){
 const next=decode(link);if(!next)return false;
 session=next;reconnects=0;$('#access').value='';
 connect();return true;
}
$('form').addEventListener('submit',e=>{
 e.preventDefault();
 const link=$('#access').value;
 if(pair(link))history.replaceState(null,'','#'+link.trim().split('#').pop());
 else $('#note').textContent='链接格式不完整，请粘贴包含 # 后内容的专属链接。';
});
$('#retry').onclick=()=>{reconnects=0;connect()};
window.addEventListener('hashchange',()=>{if(!pair(location.hash)){abort();display('pair','连接游戏','请粘贴主机提供的专属链接。')}});
function icon(button,name,nameCN) {
 button.querySelector('use').setAttribute('href','#ic-'+name);
 button.title=nameCN; button.setAttribute('aria-label',nameCN);
}
$('#sound').onclick=async function(){
 if(!audio){audio=new (window.AudioContext||window.webkitAudioContext)({latencyHint:'interactive'});volume=audio.createGain();volume.connect(audio.destination)}
 await audio.resume();sound=!sound;scheduled=0;volume.gain.value=sound ? .85 : 0;
 post(sound?'sound':'mute');icon(this,sound?'audio':'off',sound?'关闭声音':'打开声音');this.setAttribute('aria-pressed',sound);this.blur();
};
function playSamples(raw){
 if(!audio||audio.state!=='running'||document.hidden||raw.byteLength<7)return;
 const bytes=new DataView(raw), rate=bytes.getUint32(1,true),n=(raw.byteLength-5)/2;
 const now=audio.currentTime;
 if(scheduled>now+.24)return;
 const buffer=audio.createBuffer(1,n,rate),pcm=buffer.getChannelData(0);
 for(let i=0;i<n;i++)pcm[i]=bytes.getInt16(i*2+5,true)/32768;
 const src=audio.createBufferSource();src.buffer=buffer;src.connect(volume);
 if(scheduled<now+.005)scheduled=now+.045;
 src.start(scheduled);scheduled+=buffer.duration;
}
$('#help').onclick=()=>{release();dialog.showModal()};
dialog.querySelector('button').onclick=()=>dialog.close();
dialog.onclose=()=>{if(live)screen.focus({preventScroll:true})};
$('#controls').onclick=function(){controller=!controller;release();layout();this.blur()};
function setWide(on){ui.classList.toggle('wide',on);icon($('#full'),on?'exit':'full',on?'退出全屏':'全屏');layout()}
$('#full').onclick=async function(){
 this.blur();
 if(activeWide()){if(document.fullscreenElement)await document.exitFullscreen();setWide(false);return}
 try{await ui.requestFullscreen({navigationUI:'hide'})}catch{}
 setWide(true);
};
document.addEventListener('fullscreenchange',()=>setWide(!!document.fullscreenElement));
window.addEventListener('resize',layout);
window.addEventListener('keydown',e=>{
 if(dialog.open||!live||e.metaKey||e.ctrlKey||e.altKey)return;
 if(e.code==='Escape'&&activeWide()){if(!document.fullscreenElement)setWide(false);return}
 if((e.code==='Space'||e.code==='Enter')&&e.target.tagName==='BUTTON')return;
 const b=inputs[e.code];if(b===undefined)return;e.preventDefault();
 if(!e.repeat){pressed.set(e.code,1<<b);sendInput()}
});
window.addEventListener('keyup',e=>{if(pressed.delete(e.code)){e.preventDefault();sendInput()}});
for(const b of buttons){
 b.addEventListener('pointerdown',e=>{
  e.preventDefault();b.setPointerCapture(e.pointerId);touches.set(e.pointerId,1<<Number(b.dataset.bit));sendInput();
 });
 b.addEventListener('pointermove',e=>{
  if(!touches.has(e.pointerId)||!b.closest('.dpad'))return;
  const r=b.closest('.dpad').getBoundingClientRect(), x=(e.clientX-r.left)/r.width-.5, y=(e.clientY-r.top)/r.height-.5;
  const mask=(x<-.14?4:x>.14?8:0)|(y<-.14?1:y>.14?2:0);
  touches.set(e.pointerId,mask);sendInput();
 });
 for(const name of ['lostpointercapture','pointerup','pointercancel'])b.addEventListener(name,e=>{if(touches.delete(e.pointerId))sendInput()});
}
$('#pad').oncontextmenu=e=>e.preventDefault();
window.addEventListener('blur',release);
document.addEventListener('visibilitychange',()=>{
 release();if(live){post(document.hidden?'hide':'show');if(!document.hidden&&sound)post('sound')}
});
window.addEventListener('pagehide',abort);
window.addEventListener('pageshow',e=>{if(e.persisted&&session)connect()});
function pollPad(){
 if(live&&!dialog.open&&document.hasFocus()&&navigator.getGamepads){
  const pad=Array.from(navigator.getGamepads()).find(p=>p&&p.mapping==='standard');
  let n=0;
  if(pad){
   const bt=[4,5,6,11,8,9,8,9,10,7,null,null,0,1,2,3];
   bt.forEach((bit,i)=>{if(bit!==null&&pad.buttons[i]?.pressed)n|=1<<bit});
   const [x,y]=pad.axes;n|=(x<-.45?4:x>.45?8:0)|(y<-.45?1:y>.45?2:0);
  }
  if(gamepad!==n){gamepad=n;sendInput()}
 }
 requestAnimationFrame(pollPad);
}
layout();pollPad();
if(location.hash&&!pair(location.hash))display('pair','连接游戏','请粘贴完整的专属链接。');
