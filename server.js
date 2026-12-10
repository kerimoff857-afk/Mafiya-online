const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const { Pool } = require("pg");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const MAX_TIME = 180000;

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL tapılmadı!");
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === "production"
    ? { rejectUnauthorized: false }
    : undefined
});

app.use(express.json({ limit: "20kb" }));
app.use(express.static("public"));

let AUTH_SECRET;

const rooms = new Map();

function signToken(userId) {
  const payload = Buffer.from(JSON.stringify({
    id: userId,
    exp: Date.now() + 30 * 24 * 60 * 60 * 1000
  })).toString("base64url");

  const signature = crypto
    .createHmac("sha256", AUTH_SECRET)
    .update(payload)
    .digest("base64url");

  return `${payload}.${signature}`;
}

function verifyToken(token) {
  try {
    const [payload, signature] = String(token || "").split(".");
    if (!payload || !signature) return null;

    const expected = crypto
      .createHmac("sha256", AUTH_SECRET)
      .update(payload)
      .digest();

    const received = Buffer.from(signature, "base64url");

    if (
      received.length !== expected.length ||
      !crypto.timingSafeEqual(received, expected)
    ) return null;

    const data = JSON.parse(
      Buffer.from(payload, "base64url").toString()
    );

    if (!data.id || data.exp < Date.now()) return null;

    return data.id;
  } catch {
    return null;
  }
}

// QEYDİYYAT
app.post("/api/register", async (req, res) => {
  try {
    const username = String(req.body.username || "").trim();
    const password = String(req.body.password || "");

    if (!/^[\p{L}\p{N}_]{3,18}$/u.test(username)) {
      return res.status(400).json({
        error: "Oyunçu adı 3–18 simvol olmalıdır. Hərf, rəqəm və _ istifadə et."
      });
    }

    if (password.length < 8 || Buffer.byteLength(password, "utf8") > 72) {
      return res.status(400).json({
        error: "Parol ən azı 8 simvol olmalıdır."
      });
    }

    const hash = await bcrypt.hash(password, 12);

    const result = await pool.query(
      `INSERT INTO users (username, username_lower, password_hash)
       VALUES ($1, $2, $3)
       RETURNING id, username, games_played, games_won`,
      [username, username.toLowerCase(), hash]
    );

    const user = result.rows[0];

    res.json({
      message: "Qeydiyyat uğurludur!",
      token: signToken(user.id),
      user: {
        id: user.id,
        name: user.username,
        gamesPlayed: user.games_played,
        gamesWon: user.games_won
      }
    });
  } catch (error) {
    if (error.code === "23505") {
      return res.status(409).json({
        error: "Bu oyunçu adı artıq istifadə olunur."
      });
    }

    console.error("Qeydiyyat xətası:", error);
    res.status(500).json({ error: "Qeydiyyat zamanı xəta baş verdi." });
  }
});

// GİRİŞ
app.post("/api/login", async (req, res) => {
  try {
    const username = String(req.body.username || "").trim();
    const password = String(req.body.password || "");

    const result = await pool.query(
      `SELECT id, username, password_hash, games_played, games_won
       FROM users WHERE username_lower = $1`,
      [username.toLowerCase()]
    );

    if (!result.rows.length) {
      return res.status(401).json({
        error: "Oyunçu adı və ya parol yanlışdır."
      });
    }

    const user = result.rows[0];
    const valid = await bcrypt.compare(password, user.password_hash);

    if (!valid) {
      return res.status(401).json({
        error: "Oyunçu adı və ya parol yanlışdır."
      });
    }

    res.json({
      message: "Giriş uğurludur!",
      token: signToken(user.id),
      user: {
        id: user.id,
        name: user.username,
        gamesPlayed: user.games_played,
        gamesWon: user.games_won
      }
    });
  } catch (error) {
    console.error("Giriş xətası:", error);
    res.status(500).json({ error: "Giriş zamanı xəta baş verdi." });
  }
});

// HESAB MƏLUMATLARI
app.get("/api/me", async (req, res) => {
  try {
    const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    const userId = verifyToken(token);

    if (!userId) {
      return res.status(401).json({ error: "Giriş müddəti bitib." });
    }

    const result = await pool.query(
      `SELECT id, username, games_played, games_won
       FROM users WHERE id = $1`,
      [userId]
    );

    if (!result.rows.length) {
      return res.status(401).json({ error: "Hesab tapılmadı." });
    }

    const user = result.rows[0];

    res.json({
      user: {
        id: user.id,
        name: user.username,
        gamesPlayed: user.games_played,
        gamesWon: user.games_won
      }
    });
  } catch (error) {
    console.error("Profil xətası:", error);
    res.status(500).json({ error: "Profil açıla bilmədi." });
  }
});

// SOCKET GİRİŞİNİN YOXLAMASI
io.use(async (socket, next) => {
  try {
    const userId = verifyToken(socket.handshake.auth?.token);

    if (!userId) {
      return next(new Error("Hesaba daxil olmalısan."));
    }

    const result = await pool.query(
      "SELECT id, username FROM users WHERE id = $1",
      [userId]
    );

    if (!result.rows.length) {
      return next(new Error("Hesab tapılmadı."));
    }

    socket.data.user = {
      id: result.rows[0].id,
      name: result.rows[0].username
    };

    next();
  } catch (error) {
    next(new Error("Hesab yoxlanıla bilmədi."));
  }
});

app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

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

async function recordStats(r, winner) {
  if (r.statsRecorded) return;
  r.statsRecorded = true;

  for (const p of r.players) {
    const won =
      (winner === "vampires" && p.role === "Vampir") ||
      (winner === "villagers" && p.role !== "Vampir");

    try {
      await pool.query(
        `UPDATE users
         SET games_played = games_played + 1,
             games_won = games_won + $1
         WHERE id = $2`,
        [won ? 1 : 0, p.userId]
      );
    } catch (error) {
      console.error("Statistika xətası:", error);
    }
  }
}

function finish(r, message, winner) {
  clearPhaseTimer(r);
  r.phase = "ended";
  r.started = false;
  note(r, message);

  io.to(r.code).emit("phase", {
    phase: "ended",
    message
  });

  recordStats(r, winner);
}

function checkWinner(r) {
  const alive = alivePlayers(r);
  const vampires = alive.filter(p => p.role === "Vampir").length;

  if (vampires === 0) {
    finish(r, "Kəndlilər qalib gəldi!", "villagers");
    return true;
  }

  if (vampires >= alive.length - vampires) {
    finish(r, "Vampirlər qalib gəldi!", "vampires");
    return true;
  }

  return false;
}

function beginNight(r) {
  if (!r.started) return;

  clearPhaseTimer(r);

  r.phase = "night";
  r.votes = {};
  r.actions = {
    vampireVotes: {},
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

  const vampires = alivePlayers(r).filter(p => p.role === "Vampir");
  const vampireDone = vampires.every(p =>
    !!r.actions.vampireVotes[p.id]
  );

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

  const counts = {};

  Object.values(r.actions.vampireVotes).forEach(targetId => {
    counts[targetId] = (counts[targetId] || 0) + 1;
  });

  const values = Object.values(counts);

  if (values.length) {
    const max = Math.max(...values);
    const winners = Object.keys(counts).filter(id => counts[id] === max);

    if (winners.length === 1) {
      const victimId = winners[0];

      if (victimId !== r.actions.doctor) {
        r.pendingKill = victimId;
      }
    }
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

  socket.on("create", () => {
    const roomCode = code();
    const user = socket.data.user;

    const r = {
      code: roomCode,
      owner: socket.id,
      players: [{
        id: socket.id,
        userId: user.id,
        name: user.name,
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
      jokerId: null,
      statsRecorded: false
    };

    rooms.set(roomCode, r);
    socket.join(roomCode);

    socket.emit("joined", {
      code: roomCode,
      owner: true
    });

    emitRoom(r);
  });

  socket.on("join", ({ roomCode } = {}) => {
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

    const playerName = socket.data.user.name;

    r.players.push({
      id: socket.id,
      userId: socket.data.user.id,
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
    if (me.role === "Vampir" && r.actions.vampireVotes[me.id]) return;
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

    if (!target) return;

    if (me.role !== "Həkim" && target.id === me.id) return;

    if (me.role === "Vampir") {
      r.actions.vampireVotes[me.id] = target.id;
      socket.emit("actionDone", "Hədəf seçildi.");
    } else if (me.role === "Həkim") {
      if (target.id === me.id && r.doctorSelfSaveUsed) {
        return socket.emit("errorMsg", "Özünü qoruma haqqını artıq istifadə etmisən.");
      }

      if (target.id === me.id) {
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

  socket.on("vote", ({ target } = {}) => {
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

  socket.on("jokerAction", ({ target } = {}) => {
    const r = getRoom(socket.id);

    if (!r || r.phase !== "joker" || r.jokerId !== socket.id) return;

    const chosen = r.players.find(p =>
      p.id === target && p.alive && p.id !== socket.id
    );

    if (!chosen) return;

    finishJoker(r, chosen.id);
  });

  socket.on("chat", ({ message } = {}) => {
    const r = getRoom(socket.id);

    if (!r || !message || !String(message).trim()) return;

    const p = r.players.find(x => x.id === socket.id);
    if (!p) return;

    io.to(r.code).emit("chat", {
      name: p.name,
      message: String(message).slice(0, 240)
    });
  });

  socket.on("voice-signal", ({ targetId, signal } = {}) => {
  if (!targetId || !signal) return;

  for (const r of rooms.values()) {
    const sender = r.players.find(p => p.id === socket.id);
    const target = r.players.find(p => p.id === targetId);

    if (!sender || !target) continue;
    if (r.phase === "night") return;
    if (r.started && (!sender.alive || !target.alive)) return;

    io.to(targetId).emit("voice-signal", {
      from: socket.id,
      signal
    });

    return;
  }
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

// BAZA VƏ SERVERİN BAŞLADILMASI
async function startServer() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id BIGSERIAL PRIMARY KEY,
      username VARCHAR(18) NOT NULL,
      username_lower VARCHAR(18) NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      games_played INTEGER NOT NULL DEFAULT 0,
      games_won INTEGER NOT NULL DEFAULT 0
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )
  `);

  await pool.query(
    `INSERT INTO app_settings (key, value)
     VALUES ('auth_secret', $1)
     ON CONFLICT (key) DO NOTHING`,
    [crypto.randomBytes(32).toString("hex")]
  );

  const secretResult = await pool.query(
    "SELECT value FROM app_settings WHERE key = 'auth_secret'"
  );

  AUTH_SECRET = process.env.AUTH_SECRET || secretResult.rows[0].value;

  server.listen(PORT, () => {
    console.log(`MAFİYA server: ${PORT}`);
    console.log("PostgreSQL bazası qoşuldu!");
  });
}

startServer().catch(error => {
  console.error("Server başlaya bilmədi:", error);
  process.exit(1);
});