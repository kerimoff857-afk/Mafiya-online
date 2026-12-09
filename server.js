const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = process.env.PORT || 3000;
app.use(express.static("public"));

const rooms = new Map();
const code = () => Math.random().toString(36).slice(2, 8).toUpperCase();
const safeRoom = r => ({ code:r.code, players:r.players.map(p=>({id:p.id,name:p.name,alive:p.alive})), phase:r.phase, log:r.log.slice(-8), started:r.started });

function emitRoom(r) { io.to(r.code).emit("room", safeRoom(r)); }
function note(r, message) { r.log.push(message); emitRoom(r); }
function roleFor(r, id) { return r.players.find(p=>p.id===id)?.role; }

function beginNight(r) {
  r.phase = "night";
  r.votes = {};
  r.actions = {};
  r.nightStep = "vampire";
  note(r, "Gecə düşdü. Vampir, həkim və polis öz seçimlərini etsin.");
  io.to(r.code).emit("phase", {phase:r.phase, message:"Gecədir. Roluna uyğun seçim et."});
}
function beginDay(r) {
  r.phase = "day";
  r.votes = {};
  r.nightStep = null;
  const killed = r.pendingKill;
  r.pendingKill = null;
  if (killed) {
    const p = r.players.find(x=>x.id===killed);
    if (p && p.alive) { p.alive = false; note(r, `${p.name} bu gecə oyundan çıxdı.`); }
  } else note(r, "Səhər açıldı. Bu gecə heç kim oyundan çıxmadı.");
  const alive = r.players.filter(p=>p.alive);
  const vamp = alive.filter(p=>p.role==="Vampir").length;
  if (!vamp) return finish(r, "Kəndlilər qalib gəldi!");
  if (vamp >= alive.length-vamp) return finish(r, "Vampir qalib gəldi!");
  io.to(r.code).emit("phase", {phase:"day", message:"Gündüzdür. Şübhələndiyin oyunçuya səs ver."});
}
function finish(r, msg) {
  r.phase="ended"; r.started=false; note(r, msg);
  io.to(r.code).emit("phase", {phase:"ended", message:msg});
}
io.on("connection", socket => {
  socket.on("create", ({name}) => {
    const roomCode=code();
    const r={code:roomCode, owner:socket.id, players:[{id:socket.id,name:String(name||"Oyunçu").slice(0,18),alive:true,role:null}], phase:"waiting",started:false,log:["Otaq yaradıldı. Dostlarını kodla dəvət et."],votes:{},actions:{}};
    rooms.set(roomCode,r); socket.join(roomCode); socket.emit("joined",{code:roomCode,owner:true}); emitRoom(r);
  });
  socket.on("join", ({name,roomCode}) => {
    const r=rooms.get(String(roomCode||"").toUpperCase());
    if(!r) return socket.emit("errorMsg","Bu otaq kodu tapılmadı.");
    if(r.started) return socket.emit("errorMsg","Oyun artıq başlayıb.");
    if(r.players.length>=6) return socket.emit("errorMsg","Otaq doludur (6/6).");
    if(r.players.some(p=>p.id===socket.id)) return;
    r.players.push({id:socket.id,name:String(name||"Oyunçu").slice(0,18),alive:true,role:null});
    socket.join(r.code); socket.emit("joined",{code:r.code,owner:false}); note(r,`${name||"Oyunçu"} otağa qoşuldu.`);
  });
  socket.on("start", () => {
    const r=[...rooms.values()].find(x=>x.owner===socket.id);
    if(!r) return;
    if(r.players.length!==6) return socket.emit("errorMsg","Başlamaq üçün otaqda 6 oyunçu olmalıdır.");
    const roles=["Vampir","Polis","Həkim","Kəndli","Kəndli","Kəndli"];
    for(let i=roles.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[roles[i],roles[j]]=[roles[j],roles[i]];}
    r.players.forEach((p,i)=>{p.role=roles[i];p.alive=true;io.to(p.id).emit("myRole",{role:p.role});});
    r.started=true; note(r,"Oyun başladı! Aparıcı avtomatikdir. Rollar gizli paylandı."); beginNight(r);
  });
  socket.on("action", ({target}) => {
    const r=[...rooms.values()].find(x=>x.players.some(p=>p.id===socket.id));
    if(!r||r.phase!=="night") return;
    const me=r.players.find(p=>p.id===socket.id);
    const victim=r.players.find(p=>p.id===target&&p.alive);
    if(!me?.alive||!victim||victim.id===me.id) return;
    if(me.role==="Vampir") r.actions.vampire=target;
    else if(me.role==="Həkim") r.actions.doctor=target;
    else if(me.role==="Polis") {
      socket.emit("policeResult",{name:victim.name,isVampire:victim.role==="Vampir"});
      return;
    } else return;
    socket.emit("actionDone","Seçimin qəbul edildi.");
    if(r.actions.vampire && r.actions.doctor) {
      r.pendingKill = r.actions.vampire===r.actions.doctor ? null : r.actions.vampire;
      beginDay(r);
    }
  });
  socket.on("vote", ({target}) => {
    const r=[...rooms.values()].find(x=>x.players.some(p=>p.id===socket.id));
    if(!r||r.phase!=="day") return;
    const me=r.players.find(p=>p.id===socket.id), t=r.players.find(p=>p.id===target&&p.alive);
    if(!me?.alive||!t||me.id===t.id) return;
    r.votes[socket.id]=target;
    socket.emit("actionDone","Səsin qeydə alındı.");
    const living=r.players.filter(p=>p.alive);
    if(living.every(p=>r.votes[p.id])) {
      const counts={}; Object.values(r.votes).forEach(id=>counts[id]=(counts[id]||0)+1);
      const max=Math.max(...Object.values(counts));
      const winners=Object.keys(counts).filter(id=>counts[id]===max);
      if(winners.length===1){const out=r.players.find(p=>p.id===winners[0]);out.alive=false;note(r,`${out.name} səsvermə ilə oyundan çıxdı.`);}
      else note(r,"Səsvermə bərabər oldu. Heç kim çıxmadı.");
      const alive=r.players.filter(p=>p.alive), v=alive.filter(p=>p.role==="Vampir").length;
      if(!v) finish(r,"Kəndlilər qalib gəldi!");
      else if(v>=alive.length-v) finish(r,"Vampir qalib gəldi!");
      else beginNight(r);
    }
  });
  socket.on("chat", ({message}) => {
    const r=[...rooms.values()].find(x=>x.players.some(p=>p.id===socket.id));
    if(!r||!message||!String(message).trim()) return;
    const p=r.players.find(x=>x.id===socket.id);
    io.to(r.code).emit("chat",{name:p.name,message:String(message).slice(0,240)});
  });
  socket.on("disconnect",()=>{
    for(const [key,r] of rooms){
      const i=r.players.findIndex(p=>p.id===socket.id);
      if(i>=0){r.players.splice(i,1); if(!r.players.length)rooms.delete(key); else {if(r.owner===socket.id)r.owner=r.players[0].id;note(r,"Bir oyunçu otaqdan ayrıldı.");}}
    }
  });
});
server.listen(PORT,()=>console.log(`MAFİYA server: ${PORT}`));