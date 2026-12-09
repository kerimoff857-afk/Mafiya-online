const express = require("express");
const http = require("http");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
app.use(express.static("public"));

const rooms = new Map();
const MAX_TIME = 180000;

const code = () =>
  Math.random().toString(36).slice(2, 8).toUpperCase();

function safeRoom(r) {
  return {
    code: r.code,
    players: r.players.map(p => ({
      id: p.id,
      name: p.name,
      alive: p.alive
    })),
    phase: r.phase,
    log: r.log.slice(-8),
    started: r.started
  };
}

function emitRoom(r) {
  io.to(r.code).emit("room", safeRoom(r));
}

function note(r, message) {
  r.log.push(message);
  emitRoom(r);
}

function getRoom(id) {
  return [...rooms.values()].find(r =>
    r.players.some(p => p.id === id)
  );
}

function alivePlayers(r) {
  return r.players.filter(p => p.alive);
}

function roleCount(r, role) {
  return alivePlayers(r).filter(p => p.role === role).length;
}

function clearPhaseTimer(r) {
  if (r.timer) clearTimeout(r.timer);
  r.timer = null;
}

function sendRole(p, r) {
  io.to(p.id).emit("myRole", {
    role: p.role,
    canSelfSave: !r.doctorSelfSaveUsed,
    policeCanCheck: !r.policeUsed
  });
}

function checkWinner(r) {
  const alive = alivePlayers(r);
  const vampires = alive.filter(p => p.role === "Vampir").length;

  if (vampires === 0) {
    finish(r, "Kəndlilər qalib gəldi!");
    return true;
  }

  if (vampires >= alive.length - vampires) {
    finish(r, "Vampirlər qalib gəldi!");
    return true;
  }

  return false;
}

function finish(r, message) {
  clearPhaseTimer(r);
  r.phase = "ended";
  r.started = false;
  note(r, message);

  io.to(r.code).emit("phase", {
    phase: "ended",
    message
  });
}

function beginNight(r) {
  if (!r.started) return;

  clearPhaseTimer(r);

  r.phase = "night";
  r.votes = {};
  r.actions = {
    vampire: null,
    doctor: null,
    policeDone: roleCount(r, "Polis") === 0
  };
  r.pendingKill = null;

  note(r, "Gecə düşdü. Rollar öz seçimlərini etsin.");

  io.to(r.code).emit("phase", {
    phase: "night",
    seconds: 180,
    message: "Gecədir. Roluna uyğun seçim et."
  });

  r.timer = setTimeout(() => {
    if (r.phase === "night") endNight(r);
  }, MAX_TIME);

  maybeEndNight(r);
}

function maybeEndNight(r) {
  if (r.phase !== "night") return;

  const vampireDone =
    roleCount(r, "Vampir") === 0 || !!r.actions.vampire;

  const doctorDone =
    roleCount(r, "Həkim") === 0 || !!r.actions.doctor;

  const policeDone = r.actions.policeDone;

  if (vampireDone && doctorDone && policeDone) {
    endNight(r);
  }
}

function endNight(r) {
  if (r.phase !== "night") return;

  clearPhaseTimer(r);

  const victimId = r.actions.vampire;
  const savedId = r.actions.doctor;

  if (victimId && victimId !== savedId) {
    r.pendingKill = victimId;
  }

  beginDay(r);
}

function beginDay(r) {
  clearPhaseTimer(r);

  r.phase = "day";
  r.votes = {};

  if (r.pendingKill) {
    const victim = r.players.find(p => p.id === r.pendingKill);

    if (victim && victim.alive) {
      victim.alive = false;
      note(r, `${victim.name} gecə oyundan çıxdı.`);
    }
  } else {
    note(r, "Səhər açıldı. Bu gecə heç kim oyundan çıxmadı.");
  }

  r.pendingKill = null;

  if (checkWinner(r)) return;

  io.to(r.code).emit("phase", {
    phase: "day",
    seconds: 180,
    message: "Səhər açıldı. Müzakirə edin və səs verin."
  });

  r.timer = setTimeout(() => {
    if (r.phase === "day") resolveVotes(r);
  }, MAX_TIME);
}

function resolveVotes(r) {
  if (r.phase !== "day") return;

  clearPhaseTimer(r);

  const counts = {};

  Object.entries(r.votes).forEach(([voterId, targetId]) => {
    const voter = r.players.find(p => p.id === voterId && p.alive);
    const target = r.players.find(p => p.id === targetId && p.alive);

    if (voter && target) {
      counts[targetId] = (counts[targetId] || 0) + 1;
    }
  });

  const values = Object.values(counts);

  if (!values.length) {
    note(r, "Səsvermədə heç kim səs vermədi. Heç kim çıxmadı.");
    beginNight(r);
    return;
  }

  const max = Math.max(...values);
  const winners = Object.keys(counts).filter(id => counts[id] === max);

  if (winners.length !== 1) {
    note(r, "Səsvermə bərabər oldu. Heç kim çıxmadı.");
    beginNight(r);
    return;
  }

  const out = r.players.find(p => p.id === winners[0]);

  if (!out || !out.alive) {
    beginNight(r);
    return;
  }

  out.alive = false;
  note(r, `${out.name} səsvermə ilə oyundan çıxdı.`);

  if (out.role === "Joker") {
    beginJokerPhase(r, out);
    return;
  }

  if (checkWinner(r)) return;

  beginNight(r);
}

function beginJokerPhase(r, joker) {
  clearPhaseTimer(r);

  r.phase = "joker";
  r.jokerId = joker.id;

  io.to(r.code).emit("phase", {
    phase: "joker",
    seconds: 180,
    message: "Joker asıldı! İndi özü ilə aparacağı oyunçunu seçir."
  });

  io.to(joker.id).emit("jokerChoose");

  r.timer = setTimeout(() => {
    if (r.phase === "joker") finishJoker(r, null);
  }, MAX_TIME);
}

function finishJoker(r, targetId) {
  if (r.phase !== "joker") return;

  clearPhaseTimer(r);

  if (targetId) {
    const target = r.players.find(p =>
      p.id === targetId && p.alive && p.id !== r.jokerId
    );

    if (target) {
      target.alive = false;
      note(r, `Joker özü ilə ${target.name} oyunçusunu apardı!`);
    }
  } else {
    note(r, "Joker heç kimi seçmədi.");
  }

  r.jokerId = null;

  if (checkWinner(r)) return;

  beginNight(r);
}

io.on("connection", socket => {

  socket.on("create", ({ name }) => {
    const roomCode = code();

    const r = {
      code: roomCode,
      owner: socket.id,
      players: [{
        id: socket.id,
        name: String(name || "Oyunçu").slice(0, 18),
        alive: true,
        role: null
      }],
      phase: "waiting",
      started: false,
      log: ["Otaq yaradıldı. Dostlarını kodla dəvət et."],
      votes: {},
      actions: {},
      timer: null,
      doctorSelfSaveUsed: false,
      policeUsed: false,
      jokerId: null
    };

    rooms.set(roomCode, r);
    socket.join(roomCode);

    socket.emit("joined", {
      code: roomCode,
      owner: true
    });

    emitRoom(r);
  });

  socket.on("join", ({ name, roomCode }) => {
    const r = rooms.get(String(roomCode || "").toUpperCase());

    if (!r) {
      return socket.emit("errorMsg", "Bu otaq kodu tapılmadı.");
    }

    if (r.started) {
      return socket.emit("errorMsg", "Oyun artıq başlayıb.");
    }

    if (r.players.length >= 8) {
      return socket.emit("errorMsg", "Otaq doludur (8/8).");
    }

    if (r.players.some(p => p.id === socket.id)) return;

    const playerName = String(name || "Oyunçu").slice(0, 18);

    r.players.push({
      id: socket.id,
      name: playerName,
      alive: true,
      role: null
    });

    socket.join(r.code);

    socket.emit("joined", {
      code: r.code,
      owner: false
    });

    note(r, `${playerName} otağa qoşuldu.`);
  });

  socket.on("start", settings => {
    const r = [...rooms.values()].find(x => x.owner === socket.id);

    if (!r) return;

    if (r.started || r.phase !== "waiting") {
      return socket.emit("errorMsg", "Oyun artıq başlayıb.");
    }

    const count = r.players.length;

    if (count < 3 || count > 8) {
      return socket.emit("errorMsg", "Oyun üçün 3–8 nəfər lazımdır.");
    }

    const vampires = Number(settings?.vampires);
    const police = Number(settings?.police);
    const doctor = Number(settings?.doctor);
    const joker = Number(settings?.joker);

    if (![1, 2].includes(vampires) ||
        ![0, 1].includes(police) ||
        ![0, 1].includes(doctor) ||
        ![0, 1].includes(joker)) {
      return socket.emit("errorMsg", "Rol seçimləri düzgün deyil.");
    }

    const specialCount = vampires + police + doctor + joker;

    if (specialCount > count) {
      return socket.emit("errorMsg", "Seçilən rolların sayı oyunçu sayından çoxdur.");
    }

    const roles = [
      ...Array(vampires).fill("Vampir"),
      ...Array(police).fill("Polis"),
      ...Array(doctor).fill("Həkim"),
      ...Array(joker).fill("Joker")
    ];

    while (roles.length < count) {
      roles.push("Kəndli");
    }

    for (let i = roles.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [roles[i], roles[j]] = [roles[j], roles[i]];
    }

    r.players.forEach((p, i) => {
      p.role = roles[i];
      p.alive = true;
      sendRole(p, r);
    });

    r.started = true;
    r.doctorSelfSaveUsed = false;
    r.policeUsed = false;

    note(r, "Oyun başladı! Rollar gizli şəkildə paylandı.");

    beginNight(r);
  });

  socket.on("action", data => {
    const r = getRoom(socket.id);

    if (!r || r.phase !== "night") return;

    const me = r.players.find(p => p.id === socket.id);

    if (!me || !me.alive) return;

    if (me.role === "Polis" && r.actions.policeDone) return;
    if (me.role === "Vampir" && r.actions.vampire) return;
    if (me.role === "Həkim" && r.actions.doctor) return;

    if (me.role === "Polis" && data?.skip) {
      r.actions.policeDone = true;
      socket.emit("actionDone", "Bu gecə yoxlamadan keçdin. Yoxlama haqqın qalır.");
      maybeEndNight(r);
      return;
    }

    const target = r.players.find(p =>
      p.id === data?.target && p.alive
    );

    if (!target || target.id === me.id) return;

    if (me.role === "Vampir") {
      r.actions.vampire = target.id;
      socket.emit("actionDone", "Hədəf seçildi.");
    } else if (me.role === "Həkim") {
      if (target.id === me.id) {
        if (r.doctorSelfSaveUsed) {
          return socket.emit("errorMsg", "Özünü qoruma haqqını artıq istifadə etmisən.");
        }

        r.doctorSelfSaveUsed = true;
      }

      r.actions.doctor = target.id;
      socket.emit("actionDone", "Qoruyacağın oyunçu seçildi.");
      sendRole(me, r);
    } else if (me.role === "Polis") {
      if (r.policeUsed) {
        return socket.emit("errorMsg", "Polis yoxlama haqqını artıq istifadə edib.");
      }

      r.policeUsed = true;
      r.actions.policeDone = true;

      const isVampire = target.role === "Vampir";

      socket.emit("policeResult", {
        name: target.name,
        isVampire
      });

      if (!isVampire) {
        me.alive = false;
        note(r, "Polis səhv yoxlama etdi və oyundan çıxdı.");
      }

      sendRole(me, r);
    } else {
      return;
    }

    emitRoom(r);
    maybeEndNight(r);
  });

  socket.on("vote", ({ target }) => {
    const r = getRoom(socket.id);

    if (!r || r.phase !== "day") return;

    const me = r.players.find(p => p.id === socket.id && p.alive);
    const chosen = r.players.find(p => p.id === target && p.alive);

    if (!me || !chosen || me.id === chosen.id) return;

    r.votes[socket.id] = target;

    socket.emit("actionDone", "Səsin qeydə alındı.");

    const living = alivePlayers(r);

    if (living.every(p => r.votes[p.id])) {
      resolveVotes(r);
    }
  });

  socket.on("jokerAction", ({ target }) => {
    const r = getRoom(socket.id);

    if (!r || r.phase !== "joker" || r.jokerId !== socket.id) return;

    const chosen = r.players.find(p =>
      p.id === target && p.alive && p.id !== socket.id
    );

    if (!chosen) return;

    finishJoker(r, chosen.id);
  });

  socket.on("chat", ({ message }) => {
    const r = getRoom(socket.id);

    if (!r || !message || !String(message).trim()) return;

    const p = r.players.find(x => x.id === socket.id);

    io.to(r.code).emit("chat", {
      name: p.name,
      message: String(message).slice(0, 240)
    });
  });

  socket.on("disconnect", () => {
    for (const [key, r] of rooms) {
      const i = r.players.findIndex(p => p.id === socket.id);

      if (i < 0) continue;

      const [left] = r.players.splice(i, 1);

      if (r.jokerId === socket.id && r.phase === "joker") {
        finishJoker(r, null);
      }

      if (!r.players.length) {
        clearPhaseTimer(r);
        rooms.delete(key);
      } else {
        if (r.owner === socket.id) {
          r.owner = r.players[0].id;
          io.to(r.owner).emit("ownerChanged");
        }

        note(r, `${left.name} otaqdan ayrıldı.`);

        if (r.started) {
          if (checkWinner(r)) continue;

          if (r.phase === "night") maybeEndNight(r);

          if (r.phase === "day") {
            const living = alivePlayers(r);
            if (living.every(p => r.votes[p.id])) resolveVotes(r);
          }
        }
      }
    }
  });

});

server.listen(PORT, () => {
  console.log(`MAFİYA server: ${PORT}`);
});