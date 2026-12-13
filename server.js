const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const GamePhysics = require('./public/physics.js');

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

const players = {};
const balls = [];
let ballSeq = 1;

function getPlayerBunker(x, z) {
  for (const b of BUNKERS) {
    if (GamePhysics.isInsideBunker(x, z, b)) return b;
  }
  return null;
}

function isPlayerProtected(player) {
  const b = getPlayerBunker(player.x, player.z);
  if (!b) return false;
  return player.eyeHeight <= BUNKER_WALL_HEIGHT + 0.08;
}

function findFreeBunker(excludedPlayerId = null) {
  const occupiedIds = new Set(
    Object.values(players)
      .filter((p) => p.id !== excludedPlayerId)
      .map((p) => p.currentBunkerId)
      .filter(Boolean)
  );
  return BUNKERS.find((b) => !occupiedIds.has(b.id)) || BUNKERS[0];
}

io.on('connection', (socket) => {
  const startBunker = findFreeBunker();
  if (!startBunker.owner) startBunker.owner = socket.id;

  // کمی عقب‌تر از دیواره جلویی قرار می‌گیرد تا داخل پناهگاه باشد
  const spawnPos = GamePhysics.toWorld(0, 0.3, startBunker);

  players[socket.id] = {
    id: socket.id,
    x: spawnPos.x,
    z: spawnPos.z,
    yaw: startBunker.rotY,
    eyeHeight: 1.55,
    hp: 100,
    ammo: 5,
    currentBunkerId: startBunker.id,
    lastCorrectionAt: 0,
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

    const requestedX = Number(data?.x);
    const requestedZ = Number(data?.z);
    const targetX = Number.isFinite(requestedX) ? requestedX : p.x;
    const targetZ = Number.isFinite(requestedZ) ? requestedZ : p.z;
    const occupiedBunkerIds = BUNKERS.filter((bunker) =>
      Object.values(players).some(
        (other) => other.id !== socket.id && other.hp > 0 && GamePhysics.isInsideBunker(other.x, other.z, bunker)
      )
    ).map((bunker) => bunker.id);
    const resolved = GamePhysics.movePlayer(
      p.x,
      p.z,
      targetX - p.x,
      targetZ - p.z,
      BUNKERS,
      occupiedBunkerIds
    );
    let nextX = resolved.x;
    let nextZ = resolved.z;
    const correctionDistance = Math.hypot(targetX - nextX, targetZ - nextZ);
    const now = Date.now();
    if (correctionDistance >= 1.2 && now - p.lastCorrectionAt >= 500) {
      p.lastCorrectionAt = now;
      socket.emit('stateCorrection', { x: nextX, z: nextZ });
    }

    const targetBunker = getPlayerBunker(nextX, nextZ);

    if (targetBunker) {
      const someoneInside = Object.values(players).some(
        (other) => other.id !== socket.id && other.hp > 0 && GamePhysics.isInsideBunker(other.x, other.z, targetBunker)
      );
      if (someoneInside) {
        if (Math.hypot(targetX - p.x, targetZ - p.z) >= 1.2 && now - p.lastCorrectionAt >= 500) {
          p.lastCorrectionAt = now;
          socket.emit('stateCorrection', { x: p.x, z: p.z });
        }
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
    const nextYaw = Number(data?.yaw);
    const nextEyeHeight = Number(data?.eyeHeight);
    if (Number.isFinite(nextYaw)) p.yaw = nextYaw;
    if (Number.isFinite(nextEyeHeight)) p.eyeHeight = Math.max(0.45, Math.min(1.65, nextEyeHeight));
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
        if (!GamePhysics.isInsideBunker(prevX, prevZ, bunker) && GamePhysics.isInsideBunker(b.x, b.z, bunker)) {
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
                const respBunker = findFreeBunker(p.id);
                const rPos = GamePhysics.toWorld(0, 0.3, respBunker);
                if (BUNKERS.some((bunker) => bunker.owner === p.id)) {
                  BUNKERS.find((bunker) => bunker.owner === p.id).owner = null;
                }
                respBunker.owner = p.id;
                p.currentBunkerId = respBunker.id;
                p.yaw = respBunker.rotY;
                p.hp = 100;
                p.ammo = 5;
                p.x = rPos.x;
                p.z = rPos.z;
                p.eyeHeight = 1.55;
                io.emit('bunkersUpdate', BUNKERS);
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

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Bunker Ball Server -> http://localhost:${PORT}`);
});
