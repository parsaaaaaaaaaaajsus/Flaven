const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));
app.use('/three', express.static(path.join(__dirname, 'node_modules/three')));
app.use('/cannon', express.static(path.join(__dirname, 'node_modules/cannon-es')));

// پناهگاه‌ها: سمت دیواره‌دار به سمت مرکز (0, 0) و پشت (+Z محلی) باز برای ورود/خروج
const RAW_BUNKERS = [
  { id: 'b1', x: 0, z: -9 },
  { id: 'b2', x: 9, z: 0 },
  { id: 'b3', x: 0, z: 9 },
  { id: 'b4', x: -9, z: 0 },
  { id: 'b5', x: -6.5, z: -6.5 },
  { id: 'b6', x: 6.5, z: -6.5 },
  { id: 'b7', x: 6.5, z: 6.5 },
  { id: 'b8', x: -6.5, z: 6.5 }
];

// در Three.js: وکتور (0, 0, -1) پس از rotation.y = θ به (-sin θ, 0, -cos θ) تبدیل می‌شود.
// برای اینکه جهت (-sin θ, -cos θ) دقیقاً به سمت مرکز (-b.x, -b.z) باشد:
// -sin θ = -b.x  =>  sin θ = b.x
// -cos θ = -b.z  =>  cos θ = b.z
// پس θ = Math.atan2(b.x, b.z)
const BUNKERS = RAW_BUNKERS.map((b) => ({
  ...b,
  rotY: Math.atan2(b.x, b.z),
  owner: null
}));

const BUNKER_WALL_HEIGHT = 1.15;
const BUNKER_HALF_SIZE = 1.6;
const WALL_THICKNESS = 0.25;
const PLAYER_RADIUS = 0.42;

const players = {};
const balls = [];
let ballSeq = 1;

function toLocal(x, z, bunker) {
  const dx = x - bunker.x;
  const dz = z - bunker.z;
  // چرخش معکوس -rotY حول محور Y:
  // x' = x cos(-θ) + z sin(-θ) = x cos θ - z sin θ
  // z' = -x sin(-θ) + z cos(-θ) = x sin θ + z cos θ
  const c = Math.cos(bunker.rotY);
  const s = Math.sin(bunker.rotY);
  return {
    lx: dx * c - dz * s,
    lz: dx * s + dz * c
  };
}

function toWorld(lx, lz, bunker) {
  // چرخش مستقیم +rotY حول محور Y:
  // x = lx cos θ + lz sin θ
  // z = -lx sin θ + lz cos θ
  const c = Math.cos(bunker.rotY);
  const s = Math.sin(bunker.rotY);
  return {
    x: bunker.x + (lx * c + lz * s),
    z: bunker.z + (-lx * s + lz * c)
  };
}

function isInsideBunkerZone(x, z, bunker) {
  const { lx, lz } = toLocal(x, z, bunker);
  return Math.abs(lx) <= BUNKER_HALF_SIZE && Math.abs(lz) <= BUNKER_HALF_SIZE;
}

// برخورد با ۳ دیواره: جلو (lz = -half)، چپ (lx = -half)، راست (lx = +half)
// پشت (lz = +half) باز است تا بازیکن از پشت وارد شود
function resolveBunkerCollisions(x, z) {
  let outX = x;
  let outZ = z;
  const half = BUNKER_HALF_SIZE;
  const minWallDist = WALL_THICKNESS / 2 + PLAYER_RADIUS;

  for (const bunker of BUNKERS) {
    let { lx, lz } = toLocal(outX, outZ, bunker);

    // بررسی محدوده کلی پناهگاه با حاشیه ایمنی
    if (Math.abs(lx) <= half + PLAYER_RADIUS + 0.2 && Math.abs(lz) <= half + PLAYER_RADIUS + 0.2) {
      // ۱. دیواره جلو (lz = -half)
      if (Math.abs(lx) <= half + WALL_THICKNESS / 2 + PLAYER_RADIUS * 0.6) {
        const diffFront = lz - (-half);
        if (Math.abs(diffFront) < minWallDist) {
          lz = -half + (diffFront >= 0 ? minWallDist : -minWallDist);
        }
      }

      // ۲. دیواره چپ (lx = -half)
      if (lz <= half + PLAYER_RADIUS * 0.5 && lz >= -half - WALL_THICKNESS / 2 - PLAYER_RADIUS * 0.5) {
        const diffLeft = lx - (-half);
        if (Math.abs(diffLeft) < minWallDist) {
          lx = -half + (diffLeft >= 0 ? minWallDist : -minWallDist);
        }
      }

      // ۳. دیواره راست (lx = +half)
      if (lz <= half + PLAYER_RADIUS * 0.5 && lz >= -half - WALL_THICKNESS / 2 - PLAYER_RADIUS * 0.5) {
        const diffRight = lx - half;
        if (Math.abs(diffRight) < minWallDist) {
          lx = half + (diffRight >= 0 ? minWallDist : -minWallDist);
        }
      }

      const w = toWorld(lx, lz, bunker);
      outX = w.x;
      outZ = w.z;
    }
  }

  return { x: outX, z: outZ };
}

function getPlayerBunker(x, z) {
  for (const b of BUNKERS) {
    if (isInsideBunkerZone(x, z, b)) return b;
  }
  return null;
}

function isPlayerProtected(player) {
  const b = getPlayerBunker(player.x, player.z);
  if (!b) return false;
  return player.eyeHeight <= BUNKER_WALL_HEIGHT + 0.08;
}

function findFreeBunker() {
  const occupiedIds = new Set(
    Object.values(players).map((p) => p.currentBunkerId).filter(Boolean)
  );
  return BUNKERS.find((b) => !occupiedIds.has(b.id)) || BUNKERS[0];
}

io.on('connection', (socket) => {
  const startBunker = findFreeBunker();
  if (!startBunker.owner) startBunker.owner = socket.id;

  // کمی عقب‌تر از دیواره جلویی قرار می‌گیرد تا داخل پناهگاه باشد
  const spawnPos = toWorld(0, 0.3, startBunker);

  players[socket.id] = {
    id: socket.id,
    x: spawnPos.x,
    z: spawnPos.z,
    yaw: startBunker.rotY,
    eyeHeight: 1.55,
    hp: 100,
    ammo: 5,
    currentBunkerId: startBunker.id,
    color: `hsl(${Math.floor(Math.random() * 360)}, 75%, 55%)`
  };

  socket.emit('initState', {
    id: socket.id,
    bunkers: BUNKERS,
    players,
    balls
  });

  io.emit('bunkersUpdate', BUNKERS);

  socket.on('updateState', (data) => {
    const p = players[socket.id];
    if (!p || p.hp <= 0) return;

    let nextX = Math.max(-18, Math.min(18, Number(data.x) || 0));
    let nextZ = Math.max(-18, Math.min(18, Number(data.z) || 0));

    const collided = resolveBunkerCollisions(nextX, nextZ);
    nextX = collided.x;
    nextZ = collided.z;

    const targetBunker = getPlayerBunker(nextX, nextZ);

    if (targetBunker) {
      const someoneInside = Object.values(players).some(
        (other) => other.id !== socket.id && other.hp > 0 && isInsideBunkerZone(other.x, other.z, targetBunker)
      );
      if (someoneInside) {
        return;
      }

      if (targetBunker.owner !== socket.id) {
        targetBunker.owner = socket.id;
        io.emit('bunkersUpdate', BUNKERS);
      }
      p.currentBunkerId = targetBunker.id;
    } else {
      p.currentBunkerId = null;
    }

    p.x = nextX;
    p.z = nextZ;
    p.yaw = Number(data.yaw) || 0;
    p.eyeHeight = Math.max(0.45, Math.min(1.65, Number(data.eyeHeight) || 1.55));
  });

  socket.on('throwBall', (throwData) => {
    const p = players[socket.id];
    if (!p || p.hp <= 0 || p.ammo <= 0) return;

    p.ammo -= 1;
    const ball = {
      id: `ball_${ballSeq++}`,
      ownerId: socket.id,
      x: Number(throwData.x) || p.x,
      y: Number(throwData.y) || p.eyeHeight,
      z: Number(throwData.z) || p.z,
      vx: Number(throwData.vx) || 0,
      vy: Number(throwData.vy) || 0,
      vz: Number(throwData.vz) || 0,
      activeHit: true
    };
    balls.push(ball);
    socket.emit('ammoUpdate', p.ammo);
  });

  socket.on('pickupBall', (ballId) => {
    const p = players[socket.id];
    if (!p || p.hp <= 0) return;
    const idx = balls.findIndex((b) => b.id === ballId);
    if (idx !== -1) {
      const ball = balls[idx];
      const dist = Math.hypot(ball.x - p.x, ball.z - p.z);
      if (dist <= 2.6) {
        balls.splice(idx, 1);
        p.ammo += 1;
        socket.emit('ammoUpdate', p.ammo);
      }
    }
  });

  socket.on('disconnect', () => {
    BUNKERS.forEach((b) => {
      if (b.owner === socket.id) b.owner = null;
    });
    delete players[socket.id];
    io.emit('playerLeft', socket.id);
    io.emit('bunkersUpdate', BUNKERS);
  });
});

setInterval(() => {
  const dt = 1 / 30;
  const gravity = -16;

  for (let i = balls.length - 1; i >= 0; i--) {
    const b = balls[i];
    const prevX = b.x;
    const prevZ = b.z;

    b.vy += gravity * dt;
    b.x += b.vx * dt;
    b.y += b.vy * dt;
    b.z += b.vz * dt;

    if (b.y <= 0.22) {
      b.y = 0.22;
      b.vy = Math.abs(b.vy) * 0.55;
      b.vx *= 0.82;
      b.vz *= 0.82;
      if (Math.hypot(b.vx, b.vz) < 1.2) b.activeHit = false;
    }

    if (b.y <= BUNKER_WALL_HEIGHT) {
      for (const bunker of BUNKERS) {
        if (!isInsideBunkerZone(prevX, prevZ, bunker) && isInsideBunkerZone(b.x, b.z, bunker)) {
          b.x = prevX;
          b.z = prevZ;
          b.vx *= -0.5;
          b.vz *= -0.5;
          break;
        }
      }
    }

    if (b.activeHit) {
      for (const p of Object.values(players)) {
        if (p.id === b.ownerId || p.hp <= 0) continue;
        const horizDist = Math.hypot(b.x - p.x, b.z - p.z);
        const vertMatch = b.y >= 0.2 && b.y <= p.eyeHeight + 0.2;

        if (horizDist <= 0.65 && vertMatch) {
          b.activeHit = false;
          b.vx *= 0.35;
          b.vz *= 0.35;

          if (!isPlayerProtected(p)) {
            p.hp = Math.max(0, p.hp - 25);
            io.emit('playerHit', { targetId: p.id, hp: p.hp });
            if (p.hp === 0) {
              setTimeout(() => {
                if (!players[p.id]) return;
                const respBunker = findFreeBunker();
                const rPos = toWorld(0, 0.3, respBunker);
                p.hp = 100;
                p.ammo = 5;
                p.x = rPos.x;
                p.z = rPos.z;
                p.eyeHeight = 1.55;
                io.emit('playerRespawn', p);
              }, 3000);
            }
          }
          break;
        }
      }
    }
  }

  io.emit('worldSync', {
    players: Object.values(players).map((p) => ({
      id: p.id,
      x: p.x,
      z: p.z,
      yaw: p.yaw,
      eyeHeight: p.eyeHeight,
      hp: p.hp,
      currentBunkerId: p.currentBunkerId,
      color: p.color,
      protected: isPlayerProtected(p)
    })),
    balls: balls.map((b) => ({ id: b.id, x: b.x, y: b.y, z: b.z }))
  });
}, 1000 / 30);

const port = Number(process.env.PORT) || 3000;
server.listen(port, '0.0.0.0', () => {
    console.log(`Bunker Ball Server -> http://localhost:${port}`);
  });