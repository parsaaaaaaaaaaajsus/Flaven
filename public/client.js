import * as THREE from '/three/build/three.module.js';

const root = document.getElementById('game');
const welcome = document.getElementById('welcome');
const startButton = document.getElementById('start');
const message = document.getElementById('message');
const connectionLabel = document.getElementById('connection');
const healthLabel = document.getElementById('health');
const ammoLabel = document.getElementById('ammo');
const playersLabel = document.getElementById('players');
const toast = document.getElementById('toast');

const scene = new THREE.Scene();
scene.background = new THREE.Color('#a9c5c6');
scene.fog = new THREE.Fog('#a9c5c6', 25, 55);
const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 0.1, 100);
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
root.prepend(renderer.domElement);

scene.add(new THREE.HemisphereLight('#e7f2e4', '#45534b', 2.1));
const sun = new THREE.DirectionalLight('#fff1cf', 2.4);
sun.position.set(-8, 18, 7);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
scene.add(sun);

const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(42, 42),
  new THREE.MeshStandardMaterial({ color: '#667b68', roughness: 1 })
);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);
const grid = new THREE.GridHelper(40, 40, '#a8bb91', '#819780');
grid.position.y = 0.012;
scene.add(grid);
const boundary = new THREE.Mesh(
  new THREE.BoxGeometry(36, 0.18, 36),
  new THREE.MeshStandardMaterial({ color: '#394b43', roughness: 1 })
);
boundary.position.y = -0.12;
scene.add(boundary);

const bunkerMeshes = new Map();
const players = new Map();
const balls = new Map();
const keys = new Set();
const socket = window.io();
let myId = null;
let me = null;
let ready = false;
let yaw = 0;
let lastUpdate = 0;
let toastTimer;

function showToast(text) {
  toast.textContent = text;
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 1800);
}

function setConnection(text, state) {
  connectionLabel.textContent = text;
  connectionLabel.className = `connection ${state}`;
}

function buildBunker(data) {
  const group = new THREE.Group();
  group.position.set(data.x, 0, data.z);
  group.rotation.y = data.rotY;
  const material = new THREE.MeshStandardMaterial({ color: '#59666a', roughness: 0.82 });
  const wall = (width, depth, x, z) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, 1.15, depth), material.clone());
    mesh.position.set(x, 0.575, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  };
  wall(3.45, 0.25, 0, -1.6);
  wall(0.25, 3.2, -1.6, 0);
  wall(0.25, 3.2, 1.6, 0);
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(3.05, 3.05),
    new THREE.MeshStandardMaterial({ color: '#87917c', roughness: 1, side: THREE.DoubleSide })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = 0.025;
  group.add(floor);
  scene.add(group);
  bunkerMeshes.set(data.id, { group, material, data });
}

function updateBunkers(items) {
  for (const data of items) {
    let bunker = bunkerMeshes.get(data.id);
    if (!bunker) {
      buildBunker(data);
      bunker = bunkerMeshes.get(data.id);
    }
    bunker.data = data;
    const color = data.owner === myId ? '#b7d769' : data.owner ? '#d38c57' : '#59666a';
    bunker.group.traverse((object) => {
      if (object.isMesh && object.geometry.type === 'BoxGeometry') object.material.color.set(color);
    });
  }
}

function makePlayer(data) {
  const group = new THREE.Group();
  const color = new THREE.Color(data.color || '#c8ef70');
  const body = new THREE.Mesh(
    new THREE.CapsuleGeometry(0.31, 0.72, 4, 8),
    new THREE.MeshStandardMaterial({ color, roughness: 0.65 })
  );
  body.position.y = 0.78;
  body.castShadow = true;
  group.add(body);
  const head = new THREE.Mesh(
    new THREE.SphereGeometry(0.2, 12, 10),
    new THREE.MeshStandardMaterial({ color: '#e1c4a4', roughness: 0.8 })
  );
  head.position.y = 1.48;
  head.castShadow = true;
  group.add(head);
  const marker = new THREE.Mesh(
    new THREE.ConeGeometry(0.12, 0.28, 8),
    new THREE.MeshStandardMaterial({ color: '#f6f2d5', emissive: '#262a20' })
  );
  marker.rotation.x = Math.PI / 2;
  marker.position.set(0, 1.12, -0.43);
  group.add(marker);
  scene.add(group);
  const entry = { group, color: data.color };
  players.set(data.id, entry);
  return entry;
}

function updatePlayer(data) {
  const player = players.get(data.id) || makePlayer(data);
  player.group.position.set(data.x, 0, data.z);
  player.group.rotation.y = data.yaw || 0;
  player.group.visible = data.hp > 0;
  return player;
}

function syncBalls(items) {
  const seen = new Set();
  for (const data of items) {
    seen.add(data.id);
    let ball = balls.get(data.id);
    if (!ball) {
      const mesh = new THREE.Mesh(
        new THREE.SphereGeometry(0.22, 16, 12),
        new THREE.MeshStandardMaterial({ color: '#f0a94f', roughness: 0.35, metalness: 0.05, emissive: '#51270b' })
      );
      mesh.castShadow = true;
      scene.add(mesh);
      ball = { mesh };
      balls.set(data.id, ball);
    }
    ball.mesh.position.set(data.x, data.y, data.z);
  }
  for (const [id, ball] of balls) {
    if (!seen.has(id)) {
      scene.remove(ball.mesh);
      ball.mesh.geometry.dispose();
      ball.mesh.material.dispose();
      balls.delete(id);
    }
  }
}

socket.on('connect', () => setConnection('متصل به سرور', 'online'));
socket.on('disconnect', () => setConnection('اتصال قطع شد', 'offline'));
socket.on('connect_error', () => setConnection('سرور در دسترس نیست', 'offline'));
socket.on('initState', (state) => {
  myId = state.id;
  me = state.players[myId];
  yaw = me?.yaw || 0;
  ready = Boolean(me);
  updateBunkers(state.bunkers || []);
  Object.values(state.players || {}).forEach(updatePlayer);
  syncBalls(state.balls || []);
  healthLabel.textContent = me?.hp ?? 100;
  ammoLabel.textContent = me?.ammo ?? 5;
  playersLabel.textContent = Object.keys(state.players || {}).length;
  message.textContent = 'با کلیدهای WASD حرکت کن و با کلیک توپ پرتاب کن.';
});
socket.on('bunkersUpdate', updateBunkers);
socket.on('worldSync', (state) => {
  const seenPlayers = new Set();
  for (const player of state.players || []) {
    seenPlayers.add(player.id);
    updatePlayer(player);
    if (player.id === myId) {
      me = { ...me, ...player };
      healthLabel.textContent = player.hp;
    }
  }
  for (const [id, player] of players) {
    if (!seenPlayers.has(id)) {
      scene.remove(player.group);
      players.delete(id);
    }
  }
  playersLabel.textContent = seenPlayers.size;
  syncBalls(state.balls || []);
});
socket.on('ammoUpdate', (ammo) => {
  if (me) me.ammo = ammo;
  ammoLabel.textContent = ammo;
});
socket.on('playerHit', ({ targetId, hp }) => {
  if (targetId === myId) {
    healthLabel.textContent = hp;
    showToast(hp > 0 ? 'توپ خوردی!' : 'حذف شدی؛ چند لحظه دیگر برمی‌گردی.');
  }
});
socket.on('playerRespawn', (player) => {
  me = { ...me, ...player };
  yaw = player.yaw || yaw;
  healthLabel.textContent = player.hp;
  ammoLabel.textContent = player.ammo;
  showToast('دوباره وارد بازی شدی!');
});
socket.on('playerLeft', (id) => {
  const player = players.get(id);
  if (player) scene.remove(player.group);
  players.delete(id);
});

function requestPointerLock() {
  renderer.domElement.requestPointerLock?.();
}
startButton.addEventListener('click', requestPointerLock);
renderer.domElement.addEventListener('click', () => {
  if (document.pointerLockElement !== renderer.domElement) requestPointerLock();
  else throwBall();
});
document.addEventListener('pointerlockchange', () => {
  const locked = document.pointerLockElement === renderer.domElement;
  welcome.classList.toggle('hidden', locked);
  if (!locked && ready) message.textContent = 'برای ادامه، روی «ورود به بازی» بزن.';
});
document.addEventListener('pointerlockerror', () => {
  message.textContent = 'قفل ماوس ممکن نشد؛ روی صفحه بازی کلیک کن.';
});
document.addEventListener('mousemove', (event) => {
  if (document.pointerLockElement === renderer.domElement) yaw -= event.movementX * 0.0025;
});
document.addEventListener('keydown', (event) => {
  const key = event.key.toLowerCase();
  if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(key)) event.preventDefault();
  keys.add(key);
  if (key === 'e' && !event.repeat) pickUpBall();
});
document.addEventListener('keyup', (event) => keys.delete(event.key.toLowerCase()));
window.addEventListener('blur', () => keys.clear());

function throwBall() {
  if (!ready || !me || me.hp <= 0 || (me.ammo ?? 0) <= 0) {
    if (ready && me?.ammo <= 0) showToast('توپی نداری؛ توپ‌های روی زمین رو با E بردار.');
    return;
  }
  const direction = camera.getWorldDirection(new THREE.Vector3()).normalize();
  const speed = 15;
  socket.emit('throwBall', {
    x: me.x + direction.x * 0.5,
    y: me.eyeHeight || 1.55,
    z: me.z + direction.z * 0.5,
    vx: direction.x * speed,
    vy: direction.y * speed + 1.2,
    vz: direction.z * speed
  });
}

function pickUpBall() {
  if (!ready || !me) return;
  let nearest = null;
  let nearestDistance = 2.6;
  for (const [id, ball] of balls) {
    const distance = Math.hypot(ball.mesh.position.x - me.x, ball.mesh.position.z - me.z);
    if (distance < nearestDistance) {
      nearest = id;
      nearestDistance = distance;
    }
  }
  if (nearest) socket.emit('pickupBall', nearest);
  else showToast('توپی نزدیکت نیست.');
}

function animate(time) {
  requestAnimationFrame(animate);
  const elapsed = Math.min((time - (animate.previousTime || time)) / 1000, 0.05);
  animate.previousTime = time;
  if (ready && me && me.hp > 0) {
    const locked = document.pointerLockElement === renderer.domElement;
    if (locked) {
      const forwardX = -Math.sin(yaw);
      const forwardZ = -Math.cos(yaw);
      const rightX = Math.cos(yaw);
      const rightZ = -Math.sin(yaw);
      let moveX = 0;
      let moveZ = 0;
      if (keys.has('w') || keys.has('arrowup')) { moveX += forwardX; moveZ += forwardZ; }
      if (keys.has('s') || keys.has('arrowdown')) { moveX -= forwardX; moveZ -= forwardZ; }
      if (keys.has('d') || keys.has('arrowright')) { moveX += rightX; moveZ += rightZ; }
      if (keys.has('a') || keys.has('arrowleft')) { moveX -= rightX; moveZ -= rightZ; }
      const length = Math.hypot(moveX, moveZ) || 1;
      const speed = keys.has('shift') ? 7 : 5;
      me.x = THREE.MathUtils.clamp(me.x + (moveX / length) * speed * elapsed, -18, 18);
      me.z = THREE.MathUtils.clamp(me.z + (moveZ / length) * speed * elapsed, -18, 18);
      me.yaw = yaw;
      me.eyeHeight = keys.has('control') ? 0.75 : 1.55;
      socket.emit('updateState', { x: me.x, z: me.z, yaw, eyeHeight: me.eyeHeight });
    }
    const ownMesh = players.get(myId);
    if (ownMesh) {
      ownMesh.group.position.set(me.x, 0, me.z);
      ownMesh.group.rotation.y = yaw;
    }
    const back = 5.2;
    camera.position.set(me.x + Math.sin(yaw) * back, (me.eyeHeight || 1.55) + 2.1, me.z + Math.cos(yaw) * back);
    camera.lookAt(me.x - Math.sin(yaw) * 1.1, (me.eyeHeight || 1.55) + 0.15, me.z - Math.cos(yaw) * 1.1);
  }
  renderer.render(scene, camera);
}

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

requestAnimationFrame(animate);
