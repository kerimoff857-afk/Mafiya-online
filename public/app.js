const socket = io();

let myRole = null;
let roomCode = null;
let isOwner = false;
let players = [];
let phase = "waiting";
let nightTimer = null;
let doctorCanSelfSave = true;
let policeCanCheck = true;
let nightActed = false;
let dayVoted = false;

const $ = id => document.getElementById(id);

function toast(message) {
  $("toast").textContent = message;
  $("toast").style.display = "block";
  setTimeout(() => $("toast").style.display = "none", 3200);
}

function name() {
  return $("name").value.trim() || "Oyunçu";
}

$("create").onclick = () => socket.emit("create", {name: name()});

$("join").onclick = () => socket.emit("join", {
  name: name(),
  roomCode: $("roomCode").value.trim()
});

$("start").onclick = () => {
  socket.emit("start", {
    vampires: Number($("vampireCount").value),
    police: Number($("policeCount").value),
    doctor: Number($("doctorCount").value),
    joker: Number($("jokerCount").value)
  });
};

socket.on("joined", d => {
  console.log("OWNER STATUS:", d.owner);
  roomCode = d.code;
  isOwner = d.owner;

  $("home").classList.add("hidden");
  $("game").classList.remove("hidden");
  $("code").textContent = roomCode;

  $("roleSetup").classList.toggle("hidden", !isOwner);
  $("ownerWait").classList.toggle("hidden", isOwner);
  $("start").classList.toggle("hidden", !isOwner);
});

socket.on("ownerChanged", () => {
  isOwner = true;

  $("roleSetup").classList.remove("hidden");
  $("ownerWait").classList.add("hidden");
  $("start").classList.remove("hidden");

  toast("Otaq sahibi artıq sənsən!");
});

socket.on("room", r => {
  players = r.players;

  $("count").textContent = `${players.length}/8`;

  $("players").innerHTML = players.map(p =>
    `<li>${esc(p.name)} ${p.id === socket.id ? "<small>(SƏN)</small>" : ""} ${p.alive ? "" : "— oyundan çıxdı"}</li>`
  ).join("");

  $("log").innerHTML = r.log.map(x =>
    `<div>• ${esc(x)}</div>`
  ).join("");

  $("wait").classList.toggle("hidden", r.started);
  $("roleSetup").classList.toggle("hidden", !isOwner || r.started);
  $("ownerWait").classList.toggle("hidden", isOwner || r.started);

  $("start").disabled = players.length < 3 || players.length > 8;

  renderTargets();
});

socket.on("myRole", d => {
  myRole = d.role;
  doctorCanSelfSave = d.canSelfSave !== false;
  policeCanCheck = d.policeCanCheck !== false;

  $("role").textContent = d.role;

  const descriptions = {
    "Vampir": "Gecə bir oyunçu seç. Digər vampirlər də səninlə eyni hədəfi seçə bilər.",
    "Polis": "Bütün oyun ərzində yalnız bir dəfə oyunçunu yoxlaya bilərsən. İstəsən, yoxlamanı sonraya saxla.",
    "Həkim": "Gecə bir oyunçunu qoru. Başqalarını dəfələrlə, özünü isə yalnız bir dəfə qoruya bilərsən.",
    "Joker": "Köylü kimi oyna. Gündüz səsvermə ilə asılsan, seçdiyin bir oyunçunu özünlə aparacaqsan.",
    "Kəndli": "Gündüz müzakirə et və vampirləri tapmağa çalış."
  };

  $("roleText").textContent = descriptions[d.role] || "";
  renderTargets();
});

socket.on("phase", d => {
  phase = d.phase;
  nightActed = false;
  dayVoted = false;

  const labels = {
    waiting: "GÖZLƏYİR",
    night: "GECƏ",
    day: "SƏHƏR",
    joker: "JOKER SEÇİMİ",
    ended: "BİTDİ"
  };

  $("phase").textContent = labels[d.phase] || d.phase.toUpperCase();
  $("instruction").textContent = d.message;

  clearInterval(nightTimer);

  let timer = $("nightTimer");

  if (d.phase === "night" || d.phase === "day" || d.phase === "joker") {
    let seconds = d.seconds || 180;

    if (!timer) {
      timer = document.createElement("h2");
      timer.id = "nightTimer";
      $("instruction").after(timer);
    }

    timer.textContent = `⏳ ${seconds} saniyə`;

    nightTimer = setInterval(() => {
      seconds--;
      timer.textContent = `⏳ ${Math.max(0, seconds)} saniyə`;

      if (seconds <= 0) {
        clearInterval(nightTimer);
        timer.textContent = "Vaxt bitdi!";
      }
    }, 1000);
  } else if (timer) {
    timer.textContent = "";
  }

  renderTargets();
});

socket.on("actionDone", message => {
  toast(typeof message === "string" ? message : message.message);
  renderTargets();
});

socket.on("errorMsg", toast);

socket.on("policeResult", d => {
  policeCanCheck = false;
  toast(d.isVampire
    ? `${d.name}: VAMPİRDİR!`
    : `${d.name}: VAMPİR DEYİL! Polis oyundan çıxdı.`);
  renderTargets();
});

function renderTargets() {
  const area = $("targets");
  area.innerHTML = "";

  if (phase === "night" && !nightActed &&
      ["Vampir", "Həkim", "Polis"].includes(myRole)) {

    let active = players.filter(p => p.alive);

    if (myRole === "Vampir") {
      active = active.filter(p => p.id !== socket.id);
    }

    if (myRole === "Həkim" && !doctorCanSelfSave) {
      active = active.filter(p => p.id !== socket.id);
    }

    if (myRole === "Polis") {
      if (!policeCanCheck) return;
      active = active.filter(p => p.id !== socket.id);
    }

    active.forEach(p => {
      const b = document.createElement("button");
      b.textContent = p.name;

      b.onclick = () => {
        if (myRole === "Həkim" && p.id === socket.id) {
          doctorCanSelfSave = false;
        }

        nightActed = true;
        socket.emit("action", {target: p.id});
        renderTargets();
      };

      area.appendChild(b);
    });

    if (myRole === "Polis" && policeCanCheck) {
      const skip = document.createElement("button");
      skip.textContent = "Bu gecə yoxlama";

      skip.onclick = () => {
        nightActed = true;
        socket.emit("action", {skip: true});
        renderTargets();
      };

      area.appendChild(skip);
    }
  }

  if (phase === "day" && !dayVoted) {
    players.filter(p => p.alive && p.id !== socket.id).forEach(p => {
      const b = document.createElement("button");
      b.textContent = p.name;

      b.onclick = () => {
        dayVoted = true;
        socket.emit("vote", {target: p.id});
        renderTargets();
      };

      area.appendChild(b);
    });
  }

  if (phase === "joker" && myRole === "Joker") {
    players.filter(p => p.alive && p.id !== socket.id).forEach(p => {
      const b = document.createElement("button");
      b.textContent = `Özümlə apar: ${p.name}`;

      b.onclick = () => {
        area.innerHTML = "";
        socket.emit("jokerAction", {target: p.id});
      };

      area.appendChild(b);
    });
  }
}

$("send").onclick = sendChat;

$("chatInput").addEventListener("keydown", e => {
  if (e.key === "Enter") sendChat();
});

function sendChat() {
  const value = $("chatInput").value.trim();

  if (value) {
    socket.emit("chat", {message: value});
    $("chatInput").value = "";
  }
}

socket.on("chat", d => {
  const p = document.createElement("p");
  p.innerHTML = `<b>${esc(d.name)}:</b> ${esc(d.message)}`;

  $("messages").appendChild(p);
  $("messages").scrollTop = $("messages").scrollHeight;
});

function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[c]));
}

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js")
      .then(() => console.log("MAFİYA tətbiqi hazırdır!"))
      .catch(error => console.error("Xəta:", error));
  });
}