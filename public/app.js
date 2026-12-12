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
let nightAudio = null;

const $ = id => document.getElementById(id);

function toast(message) {
  const el = $("toast");
  if (!el) return;
  el.textContent = message;
  el.style.display = "block";
  setTimeout(() => {
    el.style.display = "none";
  }, 3200);
}

function setAuthMessage(message) {
  if ($("authMessage")) $("authMessage").textContent = message;
}

function esc(value) {
  return String(value).replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[c]));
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

$("authForm").onsubmit = async event => {
  event.preventDefault();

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
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password })
    });

    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Xəta baş verdi.");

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
      headers: { Authorization: `Bearer ${token}` }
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
  if (socket) socket.disconnect();

  socket = io({ auth: { token } });

  socket.on("voice-signal", async ({ from, signal } = {}) => {
    if (!from || !signal) return;
    try {
      await handleVoiceSignal(from, signal);
    } catch (error) {
      console.error("Səs bağlantı xətası:", error);
    }
  });

  socket.on("connect_error", error => {
    toast(error.message || "Serverə qoşulmaq mümkün olmadı.");
  });

  socket.on("joined", data => {
    roomCode = data.code;
    isOwner = data.owner;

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

  socket.on("room", room => {
    const oldPlayers = players;
    players = room.players || [];

    const removedPlayers = oldPlayers.filter(old =>
      !players.some(player => player.id === old.id)
    );

    const list = $("players");
    list.innerHTML = players.map(player => {
      const wasAlive = oldPlayers.some(old =>
        old.id === player.id && old.alive
      );

      return `<li class="${!player.alive && wasAlive ? "player-leaving" : ""}">
        ${esc(player.name)}
        ${player.id === socket.id ? "<small>(SƏN)</small>" : ""}
        ${player.alive ? "" : "— oyundan çıxdı"}
      </li>`;
    }).join("");

    removedPlayers.forEach(player => {
      const item = document.createElement("li");
      item.textContent = player.name;
      item.classList.add("player-leaving");
      list.appendChild(item);
      setTimeout(() => item.remove(), 750);
    });

    setTimeout(() => {
      list.querySelectorAll(".player-leaving").forEach(item => item.remove());
    }, 750);

    $("wait").classList.toggle("hidden", room.started);
    $("roleSetup").classList.toggle("hidden", !isOwner || room.started);
    $("ownerWait").classList.toggle("hidden", isOwner || room.started);
    $("start").disabled = players.length < 3 || players.length > 8;

    syncVoicePeers(room.started);
    renderTargets();
    startVoiceConnections();
  });

  socket.on("myRole", data => {
    myRole = data.role;
    doctorCanSelfSave = data.canSelfSave !== false;
    policeCanCheck = data.policeCanCheck !== false;
    $("role").textContent = data.role;

    const descriptions = {
      "Vampir": "Gecə bir oyunçu seç. Digər vampirlər də hədəf seçəcək.",
      "Polis": "Bütün oyun ərzində yalnız bir dəfə yoxlama edə bilərsən.",
      "Həkim": "Gecə bir oyunçunu qoru. Özünü yalnız bir dəfə qoruya bilərsən.",
      "Joker": "Gündüz səsvermə ilə asılsan, seçdiyin bir oyunçunu özünlə aparacaqsan.",
      "Kəndli": "Gündüz müzakirə et və vampirləri tapmağa çalış."
    };

    $("roleText").textContent = descriptions[data.role] || "";
    renderTargets();
  });

  socket.on("phase", data => {
    phase = data.phase;

    if (phase === "night") {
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

    nightActed = false;
    dayVoted = false;

    const labels = {
      waiting: "GÖZLƏYİR",
      night: "GECƏ",
      day: "SƏHƏR",
      joker: "JOKER SEÇİMİ",
      ended: "BİTDİ"
    };

    $("phase").textContent = labels[data.phase] || data.phase.toUpperCase();
    $("instruction").textContent = data.message || "";

    clearInterval(nightTimer);
    let timer = $("nightTimer");

    if (["night", "day", "joker"].includes(data.phase)) {
      let seconds = data.seconds || 180;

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

  socket.on("policeResult", data => {
    policeCanCheck = false;
    toast(data.isVampire
      ? `${data.name}: VAMPİRDİR!`
      : `${data.name}: VAMPİR DEYİL! Polis oyundan çıxdı.`);
    renderTargets();
  });

  socket.on("jokerChoose", () => {
    toast("Joker! Özünlə aparacağın oyunçunu seç.");
  });

  socket.on("chat", data => {
    const paragraph = document.createElement("p");
    paragraph.innerHTML = `<b>${esc(data.name)}:</b> ${esc(data.message)}`;
    $("messages").appendChild(paragraph);
    $("messages").scrollTop = $("messages").scrollHeight;
  });
}

$("create").onclick = () => {
  if (socket?.connected) socket.emit("create");
};

$("join").onclick = () => {
  if (!socket?.connected) return toast("Serverə qoşulmağı gözlə.");
  socket.emit("join", { roomCode: $("roomCode").value.trim() });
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
    let active = players.filter(player => player.alive);

    if (myRole === "Vampir") {
      active = active.filter(player => player.id !== socket.id);
    }

    if (myRole === "Həkim" && !doctorCanSelfSave) {
      active = active.filter(player => player.id !== socket.id);
    }

    if (myRole === "Polis") {
      if (!policeCanCheck) return;
      active = active.filter(player => player.id !== socket.id);
    }

    active.forEach(player => {
      const button = document.createElement("button");
      button.textContent = player.name;
      button.onclick = () => {
        nightActed = true;
        socket.emit("action", { target: player.id });
        renderTargets();
      };
      area.appendChild(button);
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
    players.filter(player => player.alive && player.id !== socket.id)
      .forEach(player => {
        const button = document.createElement("button");
        button.textContent = player.name;
        button.onclick = () => {
          dayVoted = true;
          socket.emit("vote", { target: player.id });
          renderTargets();
        };
        area.appendChild(button);
      });
  }

  if (phase === "joker" && myRole === "Joker") {
    players.filter(player => player.alive && player.id !== socket.id)
      .forEach(player => {
        const button = document.createElement("button");
        button.textContent = `Özümlə apar: ${player.name}`;
        button.onclick = () => {
          area.innerHTML = "";
          socket.emit("jokerAction", { target: player.id });
        };
        area.appendChild(button);
      });
  }
}

$("send").onclick = sendChat;
$("chatInput").addEventListener("keydown", event => {
  if (event.key === "Enter") sendChat();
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

function stopVoice() {
  if (localVoiceStream) {
    localVoiceStream.getTracks().forEach(track => track.stop());
    localVoiceStream = null;
  }

  Object.values(voicePeers).forEach(pc => pc.close());
  voicePeers = {};
  microphoneEnabled = false;

  document.querySelectorAll("audio[data-voice-player]").forEach(audio => {
    audio.srcObject = null;
    audio.remove();
  });

  if ($("micBtn")) $("micBtn").textContent = "🎙️ Mikrofonu aç";
  if ($("voiceStatus")) $("voiceStatus").textContent = "Səsli danışıq bağlıdır";
}

$("logout").onclick = () => {
  if (socket) socket.disconnect();
  stopVoice();
  stopNightSound();
  clearInterval(nightTimer);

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
  stopVoice();
  stopNightSound();
  clearInterval(nightTimer);

  $("game").classList.add("hidden");
  $("home").classList.remove("hidden");

  roomCode = null;
  isOwner = false;
  myRole = null;
  players = [];
  phase = "waiting";
  connectSocket();
};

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

// WebRTC səsli danışıq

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

  const transceiver = pc.addTransceiver("audio", { direction: "sendrecv" });

  if (localVoiceStream) {
    transceiver.sender.replaceTrack(localVoiceStream.getAudioTracks()[0])
      .catch(error => console.error("Mikrofon qoşulmadı:", error));
  }

  pc.ontrack = event => {
  console.log("Qarşı tərəfdən səs gəldi:", playerId);

  const stream = event.streams?.[0] ||
    new MediaStream([event.track]);

  audio.srcObject = stream;
  audio.muted = false;
  audio.volume = 1;

  audio.play()
    .then(() => {
      console.log("Qarşı tərəfin səsi səsləndirilir");
    })
    .catch(error => {
      console.error("Səs səsləndirilə bilmədi:", error);
      $("voiceStatus").textContent =
        "Səs üçün ekrana toxun və yenidən yoxla";
    });
};

  pc.onicecandidate = event => {
    if (event.candidate && socket?.connected) {
      socket.emit("voice-signal", {
        targetId: playerId,
        signal: { candidate: event.candidate }
      });
    }
  };

 pc.oniceconnectionstatechange = () => {
  console.log("ICE bağlantısı:", playerId, pc.iceConnectionState);
  $("voiceStatus").textContent =
    "Səs bağlantısı: " + pc.iceConnectionState;
};

pc.onconnectionstatechange = () => {
  console.log("WebRTC bağlantısı:", playerId, pc.connectionState);

  $("voiceStatus").textContent =
    "WebRTC: " + pc.connectionState;

  if (["failed", "closed"].includes(pc.connectionState)) {
    audio.srcObject = null;
    audio.remove();

    if (voicePeers[playerId] === pc) {
      delete voicePeers[playerId];
    }
  }
};

  return pc;
}

async function flushVoiceCandidates(pc) {
  if (!pc.remoteDescription) return;

  const pending = pc.pendingCandidates || [];
  pc.pendingCandidates = [];

  for (const candidate of pending) {
    try {
      await pc.addIceCandidate(candidate);
    } catch (error) {
      console.warn("ICE candidate əlavə edilmədi:", error);
    }
  }
}

async function handleVoiceSignal(from, signal) {
  const pc = createVoicePeer(from);

  if (signal.description) {
    await pc.setRemoteDescription(signal.description);
    await flushVoiceCandidates(pc);

    if (signal.description.type === "offer") {
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);

      socket.emit("voice-signal", {
        targetId: from,
        signal: { description: pc.localDescription }
      });
    }
  }

  if (signal.candidate) {
    if (pc.remoteDescription) {
      try {
        await pc.addIceCandidate(signal.candidate);
      } catch (error) {
        console.warn("ICE candidate əlavə edilmədi:", error);
      }
    } else {
      pc.pendingCandidates.push(signal.candidate);
    }
  }
}

async function startVoiceConnections() {
  if (!socket?.connected || !roomCode) return;

  for (const player of players) {
    if (player.id === socket.id) continue;

    const pc = createVoicePeer(player.id);

    if (socket.id < player.id &&
        !pc.voiceOfferStarted &&
        pc.signalingState === "stable") {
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
        console.error("Səs bağlantısı yaradıla bilmədi:", error);
      }
    }
  }
}

function syncVoicePeers(gameStarted) {
  const aliveIds = new Set(
    players
      .filter(player => !gameStarted || player.alive)
      .map(player => player.id)
  );

  for (const [playerId, pc] of Object.entries(voicePeers)) {
    if (!aliveIds.has(playerId)) {
      pc.close();
      delete voicePeers[playerId];

      const audio = document.querySelector(
        `audio[data-voice-player="${CSS.escape(playerId)}"]`
      );
      if (audio) audio.remove();
    }
  }

  const me = players.find(player => player.id === socket?.id);
  if (gameStarted && me && !me.alive && localVoiceStream) {
    localVoiceStream.getAudioTracks().forEach(track => {
      track.enabled = false;
    });
    $("voiceStatus").textContent = "Oyundan çıxdığın üçün mikrofon bağlıdır";
  }
}

$("micBtn").onclick = async () => {
  try {
    if (!microphoneEnabled) {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("Bu brauzerdə mikrofon dəstəklənmir.");
      }

      localVoiceStream = await navigator.mediaDevices.getUserMedia({
        audio: true
      });

      const voiceTrack = localVoiceStream.getAudioTracks()[0];
      const me = players.find(player => player.id === socket?.id);
      voiceTrack.enabled = phase !== "night" && (!me || me.alive);

      for (const pc of Object.values(voicePeers)) {
        const sender = pc.getSenders().find(item =>
          item.track?.kind === "audio"
        ) || pc.getSenders().find(item => !item.track);

        if (sender) await sender.replaceTrack(voiceTrack);
      }

      microphoneEnabled = true;
      $("micBtn").textContent = "🔴 Mikrofonu bağla";
      $("voiceStatus").textContent = phase === "night"
        ? "🌙 Gecə — mikrofon müvəqqəti bağlıdır"
        : "🎙️ Mikrofon aktivdir";
    } else {
      if (localVoiceStream) {
        localVoiceStream.getTracks().forEach(track => track.stop());
      }
      localVoiceStream = null;
      microphoneEnabled = false;

      for (const pc of Object.values(voicePeers)) {
        const sender = pc.getSenders().find(item =>
          item.track?.kind === "audio"
        );
        if (sender) await sender.replaceTrack(null);
      }

      $("micBtn").textContent = "🎙️ Mikrofonu aç";
      $("voiceStatus").textContent = "Mikrofon bağlıdır";
    }
  } catch (error) {
    $("voiceStatus").textContent = error.message === "Permission denied"
      ? "Mikrofon icazəsi verilmədi"
      : "Mikrofon açıla bilmədi";
    console.error("Mikrofon xətası:", error);
  }
};

$("loginTab").click();
loadAccount();

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js")
      .catch(error => console.error("Service Worker:", error));
  });
}