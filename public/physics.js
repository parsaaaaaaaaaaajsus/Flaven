(function (root, factory) {
  const physics = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = physics;
  } else {
    root.GamePhysics = physics;
  }
})(globalThis, function () {
  const WORLD_LIMIT = 18;
  const BUNKER_HALF_SIZE = 1.6;
  const WALL_THICKNESS = 0.25;
  const PLAYER_RADIUS = 0.42;
  const WALLS = [
    {
      minX: -BUNKER_HALF_SIZE - WALL_THICKNESS / 2,
      maxX: BUNKER_HALF_SIZE + WALL_THICKNESS / 2,
      minZ: -BUNKER_HALF_SIZE - WALL_THICKNESS / 2,
      maxZ: -BUNKER_HALF_SIZE + WALL_THICKNESS / 2
    },
    {
      minX: -BUNKER_HALF_SIZE - WALL_THICKNESS / 2,
      maxX: -BUNKER_HALF_SIZE + WALL_THICKNESS / 2,
      minZ: -BUNKER_HALF_SIZE,
      maxZ: BUNKER_HALF_SIZE
    },
    {
      minX: BUNKER_HALF_SIZE - WALL_THICKNESS / 2,
      maxX: BUNKER_HALF_SIZE + WALL_THICKNESS / 2,
      minZ: -BUNKER_HALF_SIZE,
      maxZ: BUNKER_HALF_SIZE
    }
  ];
  const BUNKER_INTERIOR = {
    minX: -BUNKER_HALF_SIZE,
    maxX: BUNKER_HALF_SIZE,
    minZ: -BUNKER_HALF_SIZE,
    maxZ: BUNKER_HALF_SIZE
  };

  function toLocal(x, z, bunker) {
    const dx = x - bunker.x;
    const dz = z - bunker.z;
    const c = Math.cos(bunker.rotY);
    const s = Math.sin(bunker.rotY);
    return { x: dx * c - dz * s, z: dx * s + dz * c };
  }

  function toWorld(x, z, bunker) {
    const c = Math.cos(bunker.rotY);
    const s = Math.sin(bunker.rotY);
    return {
      x: bunker.x + x * c + z * s,
      z: bunker.z - x * s + z * c
    };
  }

  function getWallNormal(x, z, wall, closestX, closestZ, distance) {
    if (distance > 1e-8) {
      return {
        x: (x - closestX) / distance,
        z: (z - closestZ) / distance,
        penetration: PLAYER_RADIUS - distance
      };
    }

    const edges = [
      { distance: x - wall.minX, x: -1, z: 0 },
      { distance: wall.maxX - x, x: 1, z: 0 },
      { distance: z - wall.minZ, x: 0, z: -1 },
      { distance: wall.maxZ - z, x: 0, z: 1 }
    ];
    const edge = edges.reduce((nearest, current) =>
      current.distance < nearest.distance ? current : nearest
    );
    return {
      x: edge.x,
      z: edge.z,
      penetration: PLAYER_RADIUS + edge.distance
    };
  }

  function movePlayer(x, z, deltaX, deltaZ, bunkers, occupiedBunkerIds = []) {
    const distance = Math.hypot(deltaX, deltaZ);
    const steps = Math.max(1, Math.min(24, Math.ceil(distance / (PLAYER_RADIUS * 0.45))));
    const stepX = deltaX / steps;
    const stepZ = deltaZ / steps;
    const bound = WORLD_LIMIT - PLAYER_RADIUS;
    const occupied = new Set(occupiedBunkerIds);

    for (let step = 0; step < steps; step += 1) {
      let nextX = Math.max(-bound, Math.min(bound, x + stepX));
      let nextZ = Math.max(-bound, Math.min(bound, z + stepZ));

      for (let pass = 0; pass < 3; pass += 1) {
        let collided = false;
        for (const bunker of bunkers) {
          let local = toLocal(nextX, nextZ, bunker);
          const walls = occupied.has(bunker.id) ? [...WALLS, BUNKER_INTERIOR] : WALLS;

          for (const wall of walls) {
            const closestX = Math.max(wall.minX, Math.min(wall.maxX, local.x));
            const closestZ = Math.max(wall.minZ, Math.min(wall.maxZ, local.z));
            const dx = local.x - closestX;
            const dz = local.z - closestZ;
            const distanceToWall = Math.hypot(dx, dz);

            if (distanceToWall >= PLAYER_RADIUS - 1e-8) continue;

            const normal = getWallNormal(local.x, local.z, wall, closestX, closestZ, distanceToWall);
            local.x += normal.x * normal.penetration;
            local.z += normal.z * normal.penetration;

            const world = toWorld(local.x, local.z, bunker);
            nextX = world.x;
            nextZ = world.z;
            collided = true;
          }
        }

        const clampedX = Math.max(-bound, Math.min(bound, nextX));
        const clampedZ = Math.max(-bound, Math.min(bound, nextZ));
        collided ||= clampedX !== nextX || clampedZ !== nextZ;
        nextX = clampedX;
        nextZ = clampedZ;
        if (!collided) break;
      }

      x = nextX;
      z = nextZ;
    }

    return { x, z };
  }

  function isInsideBunker(x, z, bunker) {
    const local = toLocal(x, z, bunker);
    return Math.abs(local.x) <= BUNKER_HALF_SIZE && Math.abs(local.z) <= BUNKER_HALF_SIZE;
  }

  return { movePlayer, isInsideBunker, toLocal, toWorld, PLAYER_RADIUS, WORLD_LIMIT };
});
