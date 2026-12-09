const socket=io();let myRole=null,roomCode=null,isOwner=false,players=[],phase="waiting";
const $=id=>document.getElementById(id);
function toast(t){$("toast").textContent=t;$("toast").style.display="block";setTimeout(()=>$("toast").style.display="none",3200)}
function name(){return $("name").value.trim()||"Oyunçu"}
$("create").onclick=()=>socket.emit("create",{name:name()});
$("join").onclick=()=>socket.emit("join",{name:name(),roomCode:$("roomCode").value.trim()});
$("start").onclick=()=>socket.emit("start");
socket.on("joined",d=>{roomCode=d.code;isOwner=d.owner;$("home").classList.add("hidden");$("game").classList.remove("hidden");$("code").textContent=roomCode;$("start").classList.toggle("hidden",!isOwner);});
socket.on("room",r=>{players=r.players;$("count").textContent=`${players.length}/6`;$("players").innerHTML=players.map(p=>`<li>${esc(p.name)} ${p.id===socket.id?'<small>(SƏN)</small>':''} ${p.alive?'':'— oyundan çıxdı'}</li>`).join("");$("log").innerHTML=r.log.map(x=>`<div>• ${esc(x)}</div>`).join("");$("wait").classList.toggle("hidden",r.started);$("start").disabled=players.length!==6;});
socket.on("myRole",d=>{myRole=d.role;$("role").textContent=d.role;$("roleText").textContent=d.role==="Vampir"?"Gecə bir oyunçu seç.":d.role==="Polis"?"Gecə bir oyunçunun rolunu yoxla.":d.role==="Həkim"?"Gecə bir oyunçunu qoru.":"Gündüz müzakirə et və səs ver.";});
socket.on("phase",d=>{phase=d.phase;$("phase").textContent=d.phase==="night"?"GECƏ":d.phase==="day"?"GÜNDÜZ":"BİTDİ";$("instruction").textContent=d.message;renderTargets();});
function renderTargets(){const active=players.filter(p=>p.alive&&p.id!==socket.id);$("targets").innerHTML="";if(phase==="night"&&["Vampir","Həkim","Polis"].includes(myRole)||phase==="day"){active.forEach(p=>{const b=document.createElement("button");b.textContent=p.name;b.onclick=()=>{if(phase==="day")socket.emit("vote",{target:p.id});else socket.emit("action",{target:p.id});};$("targets").appendChild(b);});}}
socket.on("actionDone",toast);socket.on("errorMsg",toast);
socket.on("policeResult",d=>toast(`${d.name}: ${d.isVampire?"VAMPİRDİR":"VAMPİR DEYİL"}`));
$("send").onclick=sendChat;$("chatInput").addEventListener("keydown",e=>{if(e.key==="Enter")sendChat()});
function sendChat(){const v=$("chatInput").value.trim();if(v){socket.emit("chat",{message:v});$("chatInput").value="";}}
socket.on("chat",d=>{const p=document.createElement("p");p.innerHTML=`<b>${esc(d.name)}:</b> ${esc(d.message)}`;$("messages").appendChild(p);$("messages").scrollTop=$("messages").scrollHeight;});
function esc(s){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
