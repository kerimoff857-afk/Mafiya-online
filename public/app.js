let socket = null;
let localVoiceStream = null;
let voicePeers = {};
let microphoneEnabled = false;
let token = localStorage.getItem("mafiya_token");
let currentUser = null;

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
let authMode = "login";

const $ = id => document.getElementById(id);

function toast(message) {
  $("toast").textContent = message;
  $("toast").style.display = "block";
  setTimeout(() => $("toast").style.display = "none", 3200);
}

function setAuthMessage(message) {
  $("authMessage").textContent = message;
}

$("loginTab").onclick = () => {
  authMode = "login";
  $("loginTab").classList.add("selected");
  $("registerTab").classList.remove("selected");
  $("authSubmit").textContent = "DAXİL OL";
  $("authPassword").placeholder = "Parolun";
  setAuthMessage("");
};

$("registerTab").onclick = () => {
  authMode = "register";
  $("registerTab").classList.add("selected");
  $("loginTab").classList.remove("selected");
  $("authSubmit").textContent = "QEYDİYYATDAN KEÇ";
  $("authPassword").placeholder = "Ən azı 8 simvol";
  setAuthMessage("");
};

$("authForm").onsubmit = async e => {
  e.preventDefault();

  const username = $("authName").value.trim();
  const password = $("authPassword").value;

  $("authSubmit").disabled = true;
  setAuthMessage("Zəhmət olmasa gözlə...");

  try {
    const endpoint = authMode === "register"
      ? "/api/register"
      : "/api/login";

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ username, password })
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.error || "Xəta baş verdi.");
    }

    token = data.token;
    localStorage.setItem("mafiya_token", token);

    currentUser = data.user;

    $("authPassword").value = "";

    showApp();
  } catch (error) {
    setAuthMessage(error.message);
  } finally {
    $("authSubmit").disabled = false;
  }
};

function showApp() {
  $("auth").classList.add("hidden");
  $("app").classList.remove("hidden");
  $("home").classList.remove("hidden");
  $("game").classList.add("hidden");

  $("playerName").textContent = currentUser.name;
  updateProfile();

  connectSocket();
}

function updateProfile() {
  if (!currentUser) return;

  $("profileName").textContent = currentUser.name;
  $("gamesPlayed").textContent = currentUser.gamesPlayed || 0;
  $("gamesWon").textContent = currentUser.gamesWon || 0;
}

async function loadAccount() {
  if (!token) return;

  try {
    const response = await fetch("/api/me", {
      headers: {
        Authorization: `Bearer ${token}`
      }
    });

    if (!response.ok) throw new Error("Giriş müddəti bitib.");

    const data = await response.json();
    currentUser = data.user;
    showApp();
  } catch {
    localStorage.removeItem("mafiya_token");
    token = null;
  }
}

function connectSocket() {
  if (socket) {
    socket.disconnect();
  }

  socket = io({
    auth: { token }
  });
socket.on("voice-signal", async ({ from, signal } = {}) => {
    if (!from || !signal) return;

    try {
      await handleVoiceSignal(from, signal);
    } catch (error) {
      console.error("Voice bağlantı xətası:", error);
    }
  });

  socket.on("connect_error", error => {
    toast(error.message || "Serverə qoşulmaq mümkün olmadı.");
  });

  socket.on("joined", d => {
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
    const oldPlayers = players;
    players = r.players;

    const removedPlayers = oldPlayers.filter(
    old => !players.some(p => p.id === old.id)
);

    const list = $("players");

list.innerHTML = players.map(p => {
  const wasAlive = oldPlayers.some(
    old => old.id === p.id && old.alive
  );

  return `<li class="${!p.alive && wasAlive ? "player-leaving" : ""}">
    ${esc(p.name)}
    ${p.id === socket.id ? "<small>(SƏN)</small>" : ""}
    ${p.alive ? "" : "— oyundan çıxdı"}
  </li>`;
}).join("");

removedPlayers.forEach(p => {
  const item = document.createElement("li");
  item.textContent = p.name;
  item.classList.add("player-leaving");
  list.appendChild(item);

  setTimeout(() => item.remove(), 750);
});

setTimeout(() => {
  list.querySelectorAll(".player-leaving").forEach(item => item.remove());
}, 750);

    $("wait").classList.toggle("hidden", r.started);
    $("roleSetup").classList.toggle("hidden", !isOwner || r.started);
    $("ownerWait").classList.toggle("hidden", isOwner || r.started);

    $("start").disabled = players.length < 3 || players.length > 8;

    renderTargets();
    startVoiceConnections();
  });

  socket.on("myRole", d => {
    myRole = d.role;
    doctorCanSelfSave = d.canSelfSave !== false;
    policeCanCheck = d.policeCanCheck !== false;

    $("role").textContent = d.role;

    const descriptions = {
      "Vampir": "Gecə bir oyunçu seç. Digər vampirlər də hədəf seçəcək.",
      "Polis": "Bütün oyun ərzində yalnız bir dəfə yoxlama edə bilərsən.",
      "Həkim": "Gecə bir oyunçunu qoru. Özünü yalnız bir dəfə qoruya bilərsən.",
      "Joker": "Gündüz səsvermə ilə asılsan, seçdiyin bir oyunçunu özünlə aparacaqsan.",
      "Kəndli": "Gündüz müzakirə et və vampirləri tapmağa çalış."
    };

    $("roleText").textContent = descriptions[d.role] || "";
    renderTargets();
  });

  socket.on("phase", d => {
    if (d.phase === "night") {
  playNightSound();

  if (localVoiceStream) {
    localVoiceStream.getAudioTracks().forEach(track => {
      track.enabled = false;
    });
  }

  $("voiceStatus").textContent = "🌙 Gecə — danışıq bağlıdır";
} else {
  stopNightSound();

  if (localVoiceStream) {
    localVoiceStream.getAudioTracks().forEach(track => {
      track.enabled = true;
    });
  }

  $("voiceStatus").textContent = microphoneEnabled
    ? "🎙️ Mikrofon aktivdir"
    : "Mikrofon bağlıdır";
}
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

  socket.on("jokerChoose", () => {
    toast("Joker! Özünlə aparacağın oyunçunu seç.");
  });

  socket.on("chat", d => {
    const p = document.createElement("p");
    p.innerHTML = `<b>${esc(d.name)}:</b> ${esc(d.message)}`;

    $("messages").appendChild(p);
    $("messages").scrollTop = $("messages").scrollHeight;
  });
}
$("create").onclick = () => {
  if (socket?.connected) socket.emit("create");
};

$("join").onclick = () => {
  if (!socket?.connected) {
    return toast("Serverə qoşulmağı gözlə.");
  }

  socket.emit("join", {
    roomCode: $("roomCode").value.trim()
  });
};

$("start").onclick = () => {
  if (!socket?.connected) return;

  socket.emit("start", {
    vampires: Number($("vampireCount").value),
    police: Number($("policeCount").value),
    doctor: Number($("doctorCount").value),
    joker: Number($("jokerCount").value)
  });
};

function renderTargets() {
  const area = $("targets");
  if (!area) return;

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
        nightActed = true;
        socket.emit("action", { target: p.id });
        renderTargets();
      };

      area.appendChild(b);
    });

    if (myRole === "Polis" && policeCanCheck) {
      const skip = document.createElement("button");
      skip.textContent = "Bu gecə yoxlama";

      skip.onclick = () => {
        nightActed = true;
        socket.emit("action", { skip: true });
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
        socket.emit("vote", { target: p.id });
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
        socket.emit("jokerAction", { target: p.id });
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

  if (value && socket?.connected) {
    socket.emit("chat", { message: value });
    $("chatInput").value = "";
  }
}

$("profileButton").onclick = () => {
  $("profile").classList.toggle("hidden");
};

$("closeProfile").onclick = () => {
  $("profile").classList.add("hidden");
};

$("logout").onclick = () => {
  if (socket) socket.disconnect();

  localStorage.removeItem("mafiya_token");
  token = null;
  currentUser = null;

  $("app").classList.add("hidden");
  $("auth").classList.remove("hidden");
  $("home").classList.remove("hidden");
  $("game").classList.add("hidden");

  $("authPassword").value = "";
  $("authName").value = "";
  $("loginTab").click();
};

$("leaveRoom").onclick = () => {
  if (socket) socket.disconnect();

  $("game").classList.add("hidden");
  $("home").classList.remove("hidden");

  roomCode = null;
  isOwner = false;
  myRole = null;
  phase = "waiting";

  connectSocket();
};

function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[c]));
}

$("loginTab").click();
loadAccount();

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js")
      .catch(error => console.error("Service Worker:", error));
  });
}
let nightAudio = null;

function playNightSound() {
  if (nightAudio) return;

  nightAudio = new Audio(
    "https://cdn.pixabay.com/audio/2022/03/15/audio_783c2e85e7.mp3"
  );

  nightAudio.loop = true;
  nightAudio.volume = 0.25;

  nightAudio.play().catch(() => {
    nightAudio = null;
  });
}

function stopNightSound() {
  if (!nightAudio) return;

  nightAudio.pause();
  nightAudio.currentTime = 0;
  nightAudio = null;
}
function createVoicePeer(playerId) {
  if (voicePeers[playerId]) return voicePeers[playerId];

  const pc = new RTCPeerConnection({
    iceServers: [{ urls: "stun:stun.l.google.com:19302" }]
  });

  voicePeers[playerId] = pc;
  pc.pendingCandidates = [];

  const audio = document.createElement("audio");
  audio.autoplay = true;
  audio.playsInline = true;
  audio.dataset.voicePlayer = playerId;
  document.body.appendChild(audio);

  pc.addTransceiver("audio", { direction: "sendrecv" });

  pc.ontrack = event => {
    audio.srcObject = event.streams[0];
    audio.play().catch(() => {});
  };

  pc.onicecandidate = event => {
    if (event.candidate && socket) {
      socket.emit("voice-signal", {
        targetId: playerId,
        signal: { candidate: event.candidate }
      });
    }
  };

  if (localVoiceStream) {
    const sender = pc.getSenders().find(s =>
      s.track?.kind === "audio"
    ) || pc.getSenders()[0];

    if (sender) {
      sender.replaceTrack(localVoiceStream.getAudioTracks()[0]);
    }
  }

  return pc;
}

async function handleVoiceSignal(from, signal) {
  const pc = createVoicePeer(from);

  if (signal.description) {
    await pc.setRemoteDescription(signal.description);

    if (signal.description.type === "offer") {
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);

      socket.emit("voice-signal", {
        targetId: from,
        signal: { description: pc.localDescription }
      });
    }
    async function startVoiceConnections() {
  if (!socket?.connected || !roomCode) return;

  for (const player of players) {
    if (player.id === socket.id) continue;

    const pc = createVoicePeer(player.id);

    if (
      socket.id < player.id &&
      !pc.voiceOfferStarted &&
      pc.signalingState === "stable"
    ) {
      pc.voiceOfferStarted = true;

      try {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);

        socket.emit("voice-signal", {
          targetId: player.id,
          signal: { description: pc.localDescription }
        });
      } catch (error) {
        pc.voiceOfferStarted = false;
        console.error("Səs bağlantısı xətası:", error);
      }
    }
  }
}

    for (const candidate of pc.pendingCandidates) {
      await pc.addIceCandidate(candidate);
    }

    pc.pendingCandidates = [];
  }

  if (signal.candidate) {
    if (pc.remoteDescription) {
      await pc.addIceCandidate(signal.candidate);
    } else {
      pc.pendingCandidates.push(signal.candidate);
    }
  }
}
  if (signal.candidate) {
    await pc.addIceCandidate(signal.candidate);
  }


$("micBtn").onclick = async () => {
  try {
    if (!microphoneEnabled) {
      localVoiceStream = await navigator.mediaDevices.getUserMedia({
        audio: true
      });
      const voiceTrack = localVoiceStream.getAudioTracks()[0];

voiceTrack.enabled = !(
  typeof phase !== "undefined" && phase === "night"
);

      for (const pc of Object.values(voicePeers)) {
        const sender = pc.getSenders().find(s => s.track?.kind === "audio")
          || pc.getSenders().find(s => !s.track);

        if (sender) {
          await sender.replaceTrack(localVoiceStream.getAudioTracks()[0]);
        }
      }

      microphoneEnabled = true;
      $("micBtn").textContent = "🔴 Mikrofonu bağla";
      $("voiceStatus").textContent = "Mikrofon aktivdir";
    } else {
      localVoiceStream?.getTracks().forEach(track => track.stop());
      localVoiceStream = null;
      microphoneEnabled = false;

      for (const pc of Object.values(voicePeers)) {
        const sender = pc.getSenders().find(s => s.track?.kind === "audio");
        if (sender) await sender.replaceTrack(null);
      }

      $("micBtn").textContent = "🎙️ Mikrofonu aç";
      $("voiceStatus").textContent = "Mikrofon bağlıdır";
    }
  } catch (error) {
    $("voiceStatus").textContent = "Mikrofon icazəsi alınmadı";
    console.error(error);
  }
};