import * as THREE from 'three';

const TIER_PRIMARY = [0x3b82f6, 0xfacc15, 0xef4444];
const TIER_ACCENT = [0xbfdbfe, 0xfff3a6, 0xfecaca];
const TRAIL = 84;
const BRICKS = 220;
const PUFFS = 150;

const FLOOR_PUFF_VERT = /* glsl */`
  attribute vec3 aOffset;
  attribute vec4 aData; // size, age01, kind, reserved
  attribute float aGroundY;
  attribute vec3 aTint;
  varying vec2 vUv;
  varying float vAge;
  varying float vGroundY;
  varying float vKind;
  varying vec3 vTint;
  varying float vWorldY;
  varying float vViewZ;
  void main() {
    vUv = uv;
    vAge = aData.y;
    vGroundY = aGroundY;
    vKind = aData.z;
    vTint = aTint;
    vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vec3 wp = aOffset + (camRight * position.x + camUp * position.y) * aData.x;
    vWorldY = wp.y;
    vec4 mv = viewMatrix * vec4(wp, 1.0);
    vViewZ = -mv.z;
    gl_Position = projectionMatrix * mv;
  }
`;
const FLOOR_PUFF_FRAG = /* glsl */`
  precision highp float;
  varying vec2 vUv;
  varying float vAge;
  varying float vGroundY;
  varying float vKind;
  varying vec3 vTint;
  varying float vWorldY;
  varying float vViewZ;
  float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h(i), h(i + vec2(1.0, 0.0)), f.x), mix(h(i + vec2(0.0, 1.0)), h(i + vec2(1.0, 1.0)), f.x), f.y); }
  float fbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * n(p); p = p * 2.07 + vec2(11.0, 7.0); a *= 0.5; } return s; }
  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float r2 = dot(p, p);
    float cloud = fbm(p * 2.2 + vTint.xy * 7.0 + vAge * 1.7);
    float soft = exp(-r2 * 3.1) * (1.0 - smoothstep(0.50, 1.0, r2)) * smoothstep(0.18, 0.72, cloud + (1.0 - r2) * 0.36);
    float groundFade = smoothstep(vGroundY + 0.02, vGroundY + 0.30, vWorldY);
    float overNearFade = smoothstep(1.8, 3.8, vViewZ);
    float life = smoothstep(0.0, 0.12, vAge) * (1.0 - smoothstep(0.55, 1.0, vAge));
    float a = soft * groundFade * overNearFade * life * mix(0.24, 0.40, vKind);
    if (a < 0.004) discard;
    vec3 col = mix(vTint, vec3(1.0), 0.34 + 0.3 * cloud);
    gl_FragColor = vec4(col, a);
  }
`;

function instancedBoxes(scene, count, name, material) {
  const m = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), material, count);
  m.name = name; m.count = 0; m.frustumCulled = false; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); scene.add(m);
  return m;
}

/** Six slope-following drift layers plus pixel bricks and soft ground-faded tyre smoke/rain spray. */
export function createDriftSystem(scene, world) {
  const skid = instancedBoxes(scene, TRAIL * 2, 'drift_skid_marks', new THREE.MeshBasicMaterial({ color: 0x0b0d14, transparent: true, opacity: 0.62, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }));
  const neon = instancedBoxes(scene, TRAIL * 2, 'drift_neon_trails', new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.74, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -3 }));
  const core = instancedBoxes(scene, TRAIL * 2, 'drift_core_lines', new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -4 }));
  const filaments = instancedBoxes(scene, TRAIL * 2, 'drift_outer_filaments', new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.7, depthWrite: false, blending: THREE.AdditiveBlending }));
  const halos = instancedBoxes(scene, 12, 'drift_ground_halos', new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.22, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -3 }));
  const bricks = instancedBoxes(scene, BRICKS, 'drift_pixel_bricks', new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.62, flatShading: true }));

  const puffGeo = new THREE.InstancedBufferGeometry();
  const quad = new THREE.PlaneGeometry(1, 1);
  puffGeo.index = quad.index; puffGeo.setAttribute('position', quad.attributes.position); puffGeo.setAttribute('uv', quad.attributes.uv);
  const pOffset = new THREE.InstancedBufferAttribute(new Float32Array(PUFFS * 3), 3).setUsage(THREE.DynamicDrawUsage);
  const pData = new THREE.InstancedBufferAttribute(new Float32Array(PUFFS * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const pTint = new THREE.InstancedBufferAttribute(new Float32Array(PUFFS * 3), 3).setUsage(THREE.DynamicDrawUsage);
  const pGround = new THREE.InstancedBufferAttribute(new Float32Array(PUFFS), 1).setUsage(THREE.DynamicDrawUsage);
  puffGeo.setAttribute('aOffset', pOffset); puffGeo.setAttribute('aData', pData); puffGeo.setAttribute('aGroundY', pGround); puffGeo.setAttribute('aTint', pTint);
  const smokePool = new THREE.Mesh(puffGeo, new THREE.ShaderMaterial({ vertexShader: FLOOR_PUFF_VERT, fragmentShader: FLOOR_PUFF_FRAG, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
  smokePool.name = 'drift_fbm_ground_fade_smoke'; smokePool.frustumCulled = false; smokePool.renderOrder = 4; scene.add(smokePool);

  const trails = new Map();
  const brickPool = Array.from({ length: BRICKS }, () => ({ life: 0, max: 1, p: new THREE.Vector3(), v: new THREE.Vector3(), rot: new THREE.Euler(), spin: new THREE.Vector3(), size: 0.1, groundY: 0, color: new THREE.Color() }));
  const puffs = Array.from({ length: PUFFS }, () => ({ life: 0, max: 1, p: new THREE.Vector3(), v: new THREE.Vector3(), size: 1, groundY: 0, kind: 0, tint: new THREE.Color() }));
  let brickCursor = 0, puffCursor = 0;
  const m4 = new THREE.Matrix4(), basis = new THREE.Matrix4(), pos = new THREE.Vector3(), dir = new THREE.Vector3(), right = new THREE.Vector3(), normal = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), scale = new THREE.Vector3(), quat = new THREE.Quaternion();
  const color = new THREE.Color(), acc = new THREE.Color();
  const rand = (a, b) => a + Math.random() * (b - a);

  function spawnBrick(p, v, groundY, size, hex, life) {
    const b = brickPool[brickCursor++ % BRICKS];
    b.life = b.max = life; b.p.copy(p); b.v.copy(v); b.groundY = groundY; b.size = size; b.color.setHex(hex);
    b.rot.set(rand(0, 6), rand(0, 6), rand(0, 6)); b.spin.set(rand(-9, 9), rand(-9, 9), rand(-9, 9));
  }
  function spawnPuff(p, v, groundY, size, kind, hex, life) {
    const s = puffs[puffCursor++ % PUFFS];
    s.life = s.max = life; s.p.copy(p); s.v.copy(v); s.groundY = groundY; s.size = size; s.kind = kind; s.tint.setHex(hex);
  }
  function burstBricks(k, count, power, mode) {    const d = k.rig.dim, sinY = Math.sin(k.yaw), cosY = Math.cos(k.yaw), floor = k.groundY ?? k.pos.y;
    for (let i = 0; i < count; i++) {
      const side = Math.random() < 0.5 ? -1 : 1;
      const p = new THREE.Vector3(k.pos.x + cosY * side * d.rearHalfTrack, k.pos.y + 0.16, k.pos.z - sinY * side * d.rearHalfTrack);
      const v = new THREE.Vector3();
      if (mode === 'jump') v.set(-sinY * rand(1, 4) + cosY * side * rand(1.2, 3.6), rand(4.5, 8.5), -cosY * rand(1, 4) - sinY * side * rand(1.2, 3.6));
      else if (mode === 'hit') v.set(rand(-6, 6), rand(3, 7.5), rand(-6, 6));
      else v.set(-sinY * rand(1, 3.5) + cosY * side * rand(1.5, 4.2), rand(1.6, 4.2), -cosY * rand(1, 3.5) - sinY * side * rand(1.5, 4.2));
      v.multiplyScalar(power);
      spawnBrick(p, v, floor, rand(0.07, 0.15), [0xef4444, 0xfacc15, 0x3b82f6, 0x22c55e][i % 4], rand(0.55, 1.0));
    }
  }

  // Deterministic ballistic arcs: bricks are laid along two predicted parabolas immediately,
  // so even a single review frame reads as a launch trajectory rather than random debris.
  function burstArc(k, count, power = 1) {
    const d = k.rig.dim, sinY = Math.sin(k.yaw), cosY = Math.cos(k.yaw), floor = k.groundY ?? k.pos.y;
    for (let i = 0; i < count; i++) {
      const side = i % 2 ? 1 : -1, u = Math.floor(i / 2) / Math.max(1, Math.ceil(count / 2) - 1), t = 0.04 + u * 0.58;
      const back = 2.1 * power, out = side * 0.32 * power, up = (7.4 + u * 0.5) * power;
      const vx = -sinY * back + cosY * out, vz = -cosY * back - sinY * out;
      const p = new THREE.Vector3(k.pos.x + cosY * side * (d.rearHalfTrack + 0.30) + vx * t, k.pos.y + 0.20 + up * t - 8.5 * t * t, k.pos.z - sinY * side * (d.rearHalfTrack + 0.30) + vz * t);
      p.y = Math.max(p.y, floor + 0.10);
      const v = new THREE.Vector3(vx, up - 17 * t, vz);
      spawnBrick(p, v, floor, 0.085 + (i % 3) * 0.018, [0xef4444, 0xfacc15, 0x3b82f6, 0x22c55e][i % 4], 0.62 + u * 0.25);
    }
  }

  function updateTrail(k, dt, time, rain) {
    const d = k.rig.dim, active = k.drift.active && k.grounded !== false && Math.hypot(k.vx, k.vz) > 6;
    let tr = trails.get(k);
    if (!tr) { tr = { pts: [], epoch: 0, was: false }; trails.set(k, tr); }
    const sinY = Math.sin(k.yaw), cosY = Math.cos(k.yaw), floor = k.groundY ?? k.pos.y;
    if (active) {
      for (const side of [-1, 1]) {
        const p = { x: k.pos.x + cosY * side * d.rearHalfTrack, y: floor, z: k.pos.z - sinY * side * d.rearHalfTrack, side, t: time, tier: Math.max(1, k.drift.tier), epoch: tr.epoch };
        const last = tr.pts[tr.pts.length - 1];
        if (!last || last.side !== side || last.epoch !== tr.epoch || Math.hypot(last.x - p.x, last.z - p.z) > 0.20) tr.pts.push(p);
      }
      while (tr.pts.length > TRAIL * 2) tr.pts.shift();
      if (Math.random() < dt * (18 + k.drift.tier * 10)) {
        const side = Math.random() < 0.5 ? -1 : 1;
        const p = new THREE.Vector3(k.pos.x + cosY * side * d.rearHalfTrack, floor + 0.08, k.pos.z - sinY * side * d.rearHalfTrack);
        const v = new THREE.Vector3(-sinY * rand(1.5, 4) + cosY * side * rand(1.5, 4), rand(1.4, 3.8), -cosY * rand(1.5, 4) - sinY * side * rand(1.5, 4));
        spawnBrick(p, v, floor, rand(0.05, 0.10), [TIER_PRIMARY[Math.max(0, k.drift.tier - 1)], 0xfacc15, 0x3b82f6][Math.floor(Math.random() * 3)], rand(0.35, 0.65));
      }
      if (Math.random() < dt * (9 + k.drift.tier * 3)) {
        const side = Math.random() < 0.5 ? -1 : 1;
        spawnPuff(new THREE.Vector3(k.pos.x + cosY * side * d.rearHalfTrack, floor + 0.2, k.pos.z - sinY * side * d.rearHalfTrack), new THREE.Vector3(cosY * side * rand(0.2, 0.9), rand(0.5, 1.1), -sinY * side * rand(0.2, 0.9)), floor, rand(1.0, 1.7), 0, 0xf3efe6, rand(0.55, 0.9));
      }
    } else if (rain && k.grounded && Math.hypot(k.vx, k.vz) > 10 && Math.random() < dt * 26) {
      const side = Math.random() < 0.5 ? -1 : 1;
      spawnPuff(new THREE.Vector3(k.pos.x + cosY * side * d.rearHalfTrack, floor + 0.14, k.pos.z - sinY * side * d.rearHalfTrack), new THREE.Vector3(-sinY * 2 + cosY * side * rand(0.5, 1.5), rand(0.8, 1.8), -cosY * 2 - sinY * side * rand(0.5, 1.5)), floor, rand(0.7, 1.2), 1, 0xdbeafe, rand(0.3, 0.5));
    }
    tr.was = active;
  }

  function writeTrailMeshes(time) {
    let si = 0, ni = 0, ci = 0, fi = 0;
    for (const tr of trails.values()) {
      for (let i = 1; i < tr.pts.length; i++) {
        const a = tr.pts[i - 1], b = tr.pts[i];
        if (a.side !== b.side || a.epoch !== b.epoch) continue;
        dir.set(b.x - a.x, b.y - a.y, b.z - a.z);
        const len = dir.length(); if (len < 0.001 || len > 3) continue;
        dir.multiplyScalar(1 / len);
        right.crossVectors(dir, up).normalize(); normal.crossVectors(right, dir).normalize();
        basis.makeBasis(right, dir, normal); quat.setFromRotationMatrix(basis);
        const age = Math.min(1, (time - b.t) / 2.6), fade = 1 - age, wid = 0.25 * (0.35 + fade * 0.65);
        const put = (mesh, index, lateral, lift, sx, sy, sz, c) => {
          pos.set((a.x + b.x) * 0.5 + right.x * lateral + normal.x * lift, (a.y + b.y) * 0.5 + right.y * lateral + normal.y * lift, (a.z + b.z) * 0.5 + right.z * lateral + normal.z * lift);
          m4.compose(pos, quat, scale.set(sx, sy, sz)); mesh.setMatrixAt(index, m4); if (c) mesh.setColorAt(index, c);
        };
        put(skid, si++, 0, 0.006, wid * 1.05, 0.006, len * 1.02);
        color.setHex(TIER_PRIMARY[Math.max(0, b.tier - 1)]).multiplyScalar(0.55 + fade * (1 + 0.34 * Math.cos(age * 14 - time * 22)));
        put(neon, ni++, 0, 0.014, wid * 0.92, 0.008, len * 1.02, color);
        acc.setHex(TIER_ACCENT[Math.max(0, b.tier - 1)]).multiplyScalar(fade * 1.25);
        put(core, ci++, 0, 0.024, wid * 0.24, 0.01, len * 1.02, acc);
        color.setHex(TIER_ACCENT[Math.max(0, b.tier - 1)]).multiplyScalar(fade);
        put(filaments, fi++, b.side * (0.20 + 0.10 * age), 0.075 + 0.09 * age, 0.022, 0.022, len * 1.04, color);
      }
    }
    skid.count = si; neon.count = ni; core.count = ci; filaments.count = fi;
    for (const m of [skid, neon, core, filaments]) { m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true; }
  }

  function updateBricks(dt) {
    let n = 0;
    for (const b of brickPool) {
      if (b.life <= 0) continue;
      b.life -= dt; b.v.y -= 17 * dt; b.p.addScaledVector(b.v, dt);
      const ground = world.surfaceY(b.p.x, b.p.z, null, b.groundY + 2);
      const floor = Number.isFinite(ground) ? ground : b.groundY;
      if (b.p.y < floor + b.size * 0.5 && b.v.y < 0) { b.p.y = floor + b.size * 0.5; b.v.y *= -0.45; b.v.x *= 0.72; b.v.z *= 0.72; }
      b.rot.x += b.spin.x * dt; b.rot.y += b.spin.y * dt; b.rot.z += b.spin.z * dt;
      const k = Math.max(0, b.life / b.max), s = b.size * (0.35 + 0.65 * Math.min(1, k * 2.2));
      quat.setFromEuler(b.rot); m4.compose(b.p, quat, scale.set(s, s, s)); bricks.setMatrixAt(n, m4); bricks.setColorAt(n, color.copy(b.color).multiplyScalar(0.55 + k * 0.75)); n++;
    }
    bricks.count = n; bricks.instanceMatrix.needsUpdate = true; if (bricks.instanceColor) bricks.instanceColor.needsUpdate = true;
  }

  function updatePuffs(dt) {
    let n = 0;
    for (const s of puffs) {
      if (s.life <= 0) continue;
      s.life -= dt; s.p.addScaledVector(s.v, dt); s.v.multiplyScalar(Math.exp(-dt * 2.2));
      const age = 1 - Math.max(0, s.life / s.max), i = n++;
      pOffset.setXYZ(i, s.p.x, s.p.y, s.p.z);
      pData.setXYZW(i, s.size * (0.55 + age * 1.25), age, s.kind, 0);
      pGround.setX(i, s.groundY);
      pTint.setXYZ(i, s.tint.r, s.tint.g, s.tint.b);
    }
    puffGeo.instanceCount = n; pOffset.needsUpdate = pData.needsUpdate = pGround.needsUpdate = pTint.needsUpdate = true;
  }

  return {
    smokePool, bricks, trails,
    update(dt, time, karts, { rain = false } = {}) {
      for (const k of karts) updateTrail(k, dt, time, rain);
      writeTrailMeshes(time);
      updateBricks(dt); updatePuffs(dt);
      let hi = 0;
      for (const k of karts) {
        if (!(k.drift.active && k.grounded)) continue;
        const d = k.rig.dim, sinY = Math.sin(k.yaw), cosY = Math.cos(k.yaw), floor = k.groundY ?? k.pos.y;
        for (const side of [-1, 1]) {
          pos.set(k.pos.x + cosY * side * d.rearHalfTrack, floor + 0.014, k.pos.z - sinY * side * d.rearHalfTrack);
          quat.setFromAxisAngle(up, k.yaw); m4.compose(pos, quat, scale.set(0.95, 0.006, 1.25)); halos.setMatrixAt(hi, m4);
          halos.setColorAt(hi, color.setHex(TIER_PRIMARY[Math.max(0, k.drift.tier - 1)])); hi++;
        }
      }
      halos.count = hi; halos.instanceMatrix.needsUpdate = true; if (halos.instanceColor) halos.instanceColor.needsUpdate = true;
    },
    burstBricks, burstArc,
    clear() {
      trails.clear(); for (const b of brickPool) b.life = 0; for (const s of puffs) s.life = 0;
      skid.count = neon.count = core.count = filaments.count = halos.count = bricks.count = 0; puffGeo.instanceCount = 0;
    },
  };
}
