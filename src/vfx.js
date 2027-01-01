import * as THREE from 'three';
import { createJetSystem } from './vfx_jet.js';
import { createDriftSystem } from './vfx_drift.js';
import { attachKartLights } from './vfx_lights.js';

const COLORS = [0xef4444, 0xfacc15, 0x3b82f6, 0x22c55e];
const SPEED_LINES = 92;
const BURST = 120;

const SPEED_VERT = /* glsl */`
  attribute vec4 aLine; // angle, seed, layer, width
  uniform float uTime;
  uniform float uLevel;
  uniform float uImpact;
  uniform float uAspect;
  uniform float uReduce;
  varying vec2 vUv;
  varying float vLayer;
  varying float vAlpha;
  void main() {
    float speed = mix(1.15, 2.1, fract(aLine.y * 7.31));
    float phase = fract(uTime * speed + aLine.y);
    float r0 = mix(0.80, 0.94, fract(aLine.y * 3.7));
    float r = mix(r0, 1.42, phase * phase);
    float len = mix(0.035, 0.085, fract(aLine.y * 5.9)) * (1.0 + uImpact * 0.8);
    vec2 dir = vec2(cos(aLine.x), sin(aLine.x));
    vec2 tangent = vec2(-dir.y, dir.x);
    float w = aLine.w * mix(1.0, 0.55, uReduce);
    vec2 p = vec2(0.5, 0.5) + dir * (r + position.y * len) + tangent * position.x * w;
    vUv = vec2(position.x + 0.5, position.y + 0.5);
    vLayer = aLine.z;
    vAlpha = smoothstep(0.0, 0.10, phase) * (1.0 - smoothstep(0.72, 1.0, phase)) * uLevel;
    p.x = (p.x - 0.5) * 2.0;
    p.y = (p.y - 0.5) * 2.0;
    // Width is authored in pixels, so correct the horizontal axis by aspect.
    p.x += tangent.x * position.x * w * (uAspect - 1.0) * 2.0;
    gl_Position = vec4(p, 0.0, 1.0);
  }
`;
const SPEED_FRAG = /* glsl */`
  varying vec2 vUv;
  varying float vLayer;
  varying float vAlpha;
  void main() {
    float core = 1.0 - smoothstep(0.0, 0.5, abs(vUv.x - 0.5));
    float taper = smoothstep(0.0, 0.2, vUv.y) * smoothstep(1.0, 0.55, vUv.y);
    vec3 col = vLayer < 0.5 ? vec3(1.0, 0.98, 0.92) : (vLayer < 1.5 ? mix(vec3(0.937, 0.267, 0.267), vec3(0.980, 0.800, 0.082), vUv.y) : vec3(0.231, 0.510, 0.965));
    float a = core * taper * vAlpha * (vLayer < 0.5 ? 0.55 : 0.8);
    if (a < 0.004) discard;
    gl_FragColor = vec4(col * (1.0 + core * 0.6), a);
  }
`;
const BURST_VERT = /* glsl */`
  attribute vec3 aColor;
  attribute float aLayer;
  attribute float aLife;
  varying vec3 vColor;
  varying float vLife;
  varying float vViewZ;
  void main() {
    vColor = aColor;
    vLife = aLife;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vViewZ = -mv.z;
    gl_PointSize = min((0.09 + aLayer * 0.03) * 420.0 / max(-mv.z, 1.0), 24.0);
    gl_Position = projectionMatrix * mv;
  }
`;
const BURST_FRAG = /* glsl */`
  varying vec3 vColor;
  varying float vLife;
  varying float vViewZ;
  void main() {
    float nearFade = smoothstep(2.2, 4.8, vViewZ);
    // Hard square pixels are intentional: this is a block burst, not a soft sprite.
    vec2 q = abs(gl_PointCoord - 0.5);
    float edge = 1.0 - smoothstep(0.40, 0.50, max(q.x, q.y));
    float a = edge * nearFade * smoothstep(0.0, 0.08, vLife) * smoothstep(1.0, 0.7, vLife);
    if (a < 0.01) discard;
    gl_FragColor = vec4(vColor * (1.0 + (1.0 - vLife) * 0.8), a);
  }
`;
const RING_VERT = /* glsl */`
  varying vec2 vUv;
  varying float vWorldY;
  void main() { vUv = uv; vec4 w = modelMatrix * vec4(position, 1.0); vWorldY = w.y; gl_Position = projectionMatrix * viewMatrix * w; }
`;
const RING_FRAG = /* glsl */`
  uniform float uAge;
  uniform float uFloorY;
  uniform vec3 uColor;
  varying vec2 vUv;
  varying float vWorldY;
  void main() {
    float r = length(vUv - 0.5) * 2.0;
    float radius = mix(0.22, 0.95, uAge);
    float ring = smoothstep(0.0, 0.05, r - radius) * (1.0 - smoothstep(0.05, 0.13, r - radius));
    float floorFade = smoothstep(uFloorY + 0.02, uFloorY + 0.28, vWorldY);
    float a = ring * floorFade * (1.0 - uAge) * (1.0 - uAge);
    if (a < 0.004) discard;
    gl_FragColor = vec4(uColor * 1.4, a);
  }
`;
const SHIELD_VERT = /* glsl */`
  varying vec3 vN;
  varying vec3 vV;
  varying vec3 vP;
  void main() { vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); vP = position; gl_Position = projectionMatrix * mv; }
`;
const SHIELD_FRAG = /* glsl */`
  uniform float uTime;
  uniform float uHit;
  uniform float uAlpha;
  varying vec3 vN;
  varying vec3 vV;
  varying vec3 vP;
  void main() {
    float fres = pow(max(1.0 - abs(dot(normalize(vN), normalize(vV))), 0.0001), 2.2);
    float wave = 0.5 + 0.5 * sin(vP.y * 9.0 - uTime * 5.0);
    float grid = max(1.0 - smoothstep(0.0, 0.08, abs(fract(vP.y * 3.0) - 0.5)), 1.0 - smoothstep(0.0, 0.08, abs(fract(atan(vP.z, vP.x) * 1.9) - 0.5)));
    float hit = uHit * (0.6 + 0.4 * sin(vP.y * 24.0 + uTime * 30.0));
    float a = (fres * (0.36 + wave * 0.22) + grid * fres * 0.3 + hit * 0.5) * uAlpha;
    if (a < 0.004) discard;
    gl_FragColor = vec4(mix(vec3(0.231, 0.510, 0.965), vec3(1.0, 0.92, 0.5), hit + grid * 0.25), min(a, 0.78));
  }
`;

function makeItemHalo() {
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3,
    uniforms: { uTime: { value: 0 }, uColor: { value: new THREE.Color(COLORS[1]) } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
    fragmentShader: `uniform float uTime; uniform vec3 uColor; varying vec2 vUv; void main(){ float r=length(vUv-0.5)*2.0; float ring=smoothstep(0.04,0.0,abs(r-0.72))+0.6*smoothstep(0.035,0.0,abs(r-0.46-0.05*sin(uTime*2.4))); float glow=exp(-r*r*3.2)*0.20; float a=(ring*0.34+glow)*smoothstep(1.0,0.82,r); if(a<0.004)discard; gl_FragColor=vec4(mix(uColor,vec3(1.0),ring*0.35),a); }`,
  });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 3.2), mat); m.rotation.x = -Math.PI / 2; m.name = 'item_halo'; m.renderOrder = 2;
  return m;
}

/** Master VFX: jets, drift, speed lines, item effects, shield singleton, projectiles and traps. */
export function createVfx(scene, camera, world) {
  const jets = new Map(), lights = new Map();
  const drift = createDriftSystem(scene, world);

  // 92 instanced screen-space streaks: 46 needles, 23 broad cuts, 23 chromatic companions.
  const lineGeo = new THREE.InstancedBufferGeometry();
  const quad = new THREE.PlaneGeometry(1, 1);
  lineGeo.index = quad.index; lineGeo.setAttribute('position', quad.attributes.position);
  const lines = new Float32Array(SPEED_LINES * 4);
  for (let i = 0; i < SPEED_LINES; i++) {
    const layer = i % 4 === 0 ? 1 : i % 4 === 2 ? 2 : 0;
    lines[i * 4] = i / SPEED_LINES * Math.PI * 2 + Math.sin(i * 12.9898) * 0.05;
    lines[i * 4 + 1] = (Math.sin(i * 78.233) * 43758.5453) % 1; if (lines[i * 4 + 1] < 0) lines[i * 4 + 1] += 1;
    lines[i * 4 + 2] = layer; lines[i * 4 + 3] = layer === 0 ? 0.0022 : layer === 1 ? 0.0062 : 0.0034;
  }
  lineGeo.setAttribute('aLine', new THREE.InstancedBufferAttribute(lines, 4)); lineGeo.instanceCount = SPEED_LINES;
  const speedMat = new THREE.ShaderMaterial({ uniforms: { uTime: { value: 0 }, uLevel: { value: 0 }, uImpact: { value: 0 }, uAspect: { value: 16 / 9 }, uReduce: { value: 0 } }, vertexShader: SPEED_VERT, fragmentShader: SPEED_FRAG, transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending });
  const speedMesh = new THREE.Mesh(lineGeo, speedMat); speedMesh.name = 'vfx_speed_lines_92'; speedMesh.frustumCulled = false; speedMesh.renderOrder = 30; speedMesh.visible = false; scene.add(speedMesh);

  // Ground shock ring: only the stepped/world-height fade prevents a hard intersection with the road.
  const ringMat = new THREE.ShaderMaterial({ uniforms: { uAge: { value: 1 }, uFloorY: { value: 0 }, uColor: { value: new THREE.Color(COLORS[1]) } }, vertexShader: RING_VERT, fragmentShader: RING_FRAG, transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -3 });
  const shock = new THREE.Mesh(new THREE.PlaneGeometry(5.2, 5.2), ringMat); shock.name = 'vfx_ground_shock_ring'; shock.rotation.x = -Math.PI / 2; shock.visible = false; shock.renderOrder = 5; scene.add(shock);
  let shockT = 1;

  // Block burst point pool. Point size and near-lens fade are hard-limited in the vertex shader.
  const bPos = new Float32Array(BURST * 3), bCol = new Float32Array(BURST * 3), bLayer = new Float32Array(BURST), bLife = new Float32Array(BURST);
  const bGeo = new THREE.BufferGeometry(); bGeo.setAttribute('position', new THREE.BufferAttribute(bPos, 3).setUsage(THREE.DynamicDrawUsage)); bGeo.setAttribute('aColor', new THREE.BufferAttribute(bCol, 3).setUsage(THREE.DynamicDrawUsage)); bGeo.setAttribute('aLayer', new THREE.BufferAttribute(bLayer, 1)); bGeo.setAttribute('aLife', new THREE.BufferAttribute(bLife, 1).setUsage(THREE.DynamicDrawUsage));
  const burstMesh = new THREE.Points(bGeo, new THREE.ShaderMaterial({ vertexShader: BURST_VERT, fragmentShader: BURST_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
  burstMesh.name = 'vfx_item_burst'; burstMesh.frustumCulled = false; burstMesh.renderOrder = 9; scene.add(burstMesh);
  const burst = Array.from({ length: BURST }, () => ({ life: 0, max: 1, p: new THREE.Vector3(), v: new THREE.Vector3(), floor: 0 }));
  let burstCursor = 0;
  const c = new THREE.Color();
  function spawnBurst(p, floor, count, power = 1) {
    for (let i = 0; i < count; i++) {
      const b = burst[burstCursor], a = Math.random() * Math.PI * 2, up = 2.5 + Math.random() * 6.5, out = (1.5 + Math.random() * 5.5) * power;
      b.life = b.max = 0.45 + Math.random() * 0.45; b.p.copy(p); b.v.set(Math.cos(a) * out, up * power, Math.sin(a) * out); b.floor = floor;
      c.setHex(COLORS[i % 4]); const n = (burstCursor % BURST) * 3; bCol[n] = c.r; bCol[n + 1] = c.g; bCol[n + 2] = c.b; bLayer[burstCursor] = i % 3;
      burstCursor = (burstCursor + 1) % BURST;
    }
    bGeo.attributes.aColor.needsUpdate = true; bGeo.attributes.aLayer.needsUpdate = true;
  }
  function updateBurst(dt) {
    for (let i = 0; i < BURST; i++) {
      const b = burst[i]; if (b.life <= 0) { bLife[i] = 1; continue; }
      b.life -= dt; b.v.y -= 15 * dt; b.p.addScaledVector(b.v, dt);
      if (b.p.y < b.floor + 0.06 && b.v.y < 0) { b.p.y = b.floor + 0.06; b.v.y *= -0.45; b.v.x *= 0.7; b.v.z *= 0.7; }
      bPos[i * 3] = b.p.x; bPos[i * 3 + 1] = b.p.y; bPos[i * 3 + 2] = b.p.z; bLife[i] = 1 - Math.max(0, b.life / b.max);
    }
    bGeo.attributes.position.needsUpdate = true; bGeo.attributes.aLife.needsUpdate = true;
  }

  const shield = new THREE.Mesh(new THREE.SphereGeometry(1, 28, 18), new THREE.ShaderMaterial({ uniforms: { uTime: { value: 0 }, uHit: { value: 0 }, uAlpha: { value: 0 } }, vertexShader: SHIELD_VERT, fragmentShader: SHIELD_FRAG, transparent: true, depthWrite: false, side: THREE.FrontSide }));
  shield.name = 'vfx_shield'; shield.visible = false; shield.renderOrder = 8; scene.add(shield);
  let shieldHit = 0;

  // Item boxes receive a breathing ground halo, tilted orbit and three small stars.
  const itemFx = world.itemBoxes.map((b, i) => {
    const g = new THREE.Group(); g.name = 'item_glow'; g.position.set(b.x, b.y - 0.24, b.z); scene.add(g);
    const halo = makeItemHalo(); g.add(halo);
    const orbit = new THREE.Mesh(new THREE.TorusGeometry(0.9, 0.018, 5, 40), new THREE.MeshBasicMaterial({ color: COLORS[i % 3], transparent: true, opacity: 0.8, depthWrite: false, blending: THREE.AdditiveBlending }));
    orbit.name = 'item_orbit'; orbit.rotation.set(1.1, 0, i); g.add(orbit);
    const stars = [];
    for (let k = 0; k < 3; k++) { const s = new THREE.Mesh(new THREE.OctahedronGeometry(0.055, 0), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending })); s.name = 'item_stars'; g.add(s); stars.push(s); }
    return { b, g, halo, orbit, stars };
  });

  function attachKart(k) {
    if (!jets.has(k)) jets.set(k, createJetSystem(k.rig));
    if (!lights.has(k)) lights.set(k, attachKartLights(k.rig, { isPlayer: k.isPlayer }));
  }
  function detachKart(k) {
    const j = jets.get(k); if (j) k.rig.root.remove(j.group); jets.delete(k);
    const l = lights.get(k); if (l) k.rig.root.remove(l.group); lights.delete(k);
  }

  function createProjectileMesh() {
    const g = new THREE.Group(); g.name = 'vfx_pencil_rocket';
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 1.25, 6), new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.58, flatShading: true })); body.rotation.x = Math.PI / 2; g.add(body);
    const wood = new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.42, 6), new THREE.MeshStandardMaterial({ color: 0xe9c9a0, roughness: 0.8, flatShading: true })); wood.rotation.x = Math.PI / 2; wood.position.z = 0.83; g.add(wood);
    const lead = new THREE.Mesh(new THREE.ConeGeometry(0.075, 0.18, 6), new THREE.MeshStandardMaterial({ color: 0x23262d, roughness: 0.6, flatShading: true })); lead.rotation.x = Math.PI / 2; lead.position.z = 1.08; g.add(lead);
    const eraser = new THREE.Mesh(new THREE.CylinderGeometry(0.205, 0.205, 0.2, 6), new THREE.MeshStandardMaterial({ color: 0xef4444, roughness: 0.7, flatShading: true })); eraser.rotation.x = Math.PI / 2; eraser.position.z = -0.72; g.add(eraser);
    const flame = new THREE.Mesh(new THREE.ConeGeometry(0.2, 1.0, 8, 1, true), new THREE.MeshBasicMaterial({ color: 0x3b82f6, transparent: true, opacity: 0.8, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide })); flame.rotation.x = -Math.PI / 2; flame.position.z = -1.32; flame.name = 'projectile_flame'; g.add(flame);
    for (let i = 0; i < 2; i++) { const s = new THREE.Mesh(new THREE.TorusGeometry(0.33, 0.018, 5, 22, Math.PI * 1.3), new THREE.MeshBasicMaterial({ color: i ? 0xef4444 : 0xfacc15, transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending })); s.name = 'projectile_orbit'; s.rotation.z = i * Math.PI; s.position.z = -0.2 - i * 0.35; g.add(s); }
    g.userData.spin = g.children.slice(-2);
    return g;
  }
  function createTrapMesh() {
    const g = new THREE.Group(); g.name = 'vfx_spring_trap';
    const base = makeItemHalo(); base.name = 'trap_warning_ring'; base.scale.setScalar(0.9); base.position.y = -0.2; g.add(base);
    const points = []; for (let i = 0; i <= 40; i++) { const t = i / 40 * Math.PI * 6; points.push(new THREE.Vector3(Math.cos(t) * 0.32, i / 40 * 0.62, Math.sin(t) * 0.32)); }
    const spring = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 80, 0.045, 6), new THREE.MeshStandardMaterial({ color: 0x9ca3af, roughness: 0.35, metalness: 0.7 })); spring.name = 'trap_spring'; g.add(spring);
    const head = new THREE.Mesh(new THREE.OctahedronGeometry(0.3, 0), new THREE.MeshStandardMaterial({ color: 0xef4444, roughness: 0.6, flatShading: true, emissive: 0xef4444, emissiveIntensity: 0.25 })); head.position.y = 0.82; head.name = 'trap_core'; g.add(head);
    const crown = new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.025, 5, 24), new THREE.MeshBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending })); crown.position.y = 0.82; crown.name = 'trap_orbit'; g.add(crown);
    g.userData.animated = [base, head, crown];
    return g;
  }

  let impact = 0, speedLevel = 0, shake = 0, reduced = false;
  const boostBrickClock = new Map();
  const api = {
    drift, jets, lights, speedMesh, shield,
    attachKart, detachKart, createProjectileMesh, createTrapMesh,
    setReducedMotion(v) { reduced = !!v; },
    clear() {
      drift.clear(); speedLevel = 0; impact = 0; shake = 0; speedMesh.visible = false; shock.visible = false; shield.visible = false;
      for (const b of burst) b.life = 0; for (const j of jets.values()) j.reset();
    },
    event(type, data) {
      const k = data?.k; if (!k) return;
      const floor = k.groundY ?? k.pos.y, p = new THREE.Vector3(k.pos.x, k.pos.y + 0.7, k.pos.z);
      if (type === 'go' || type === 'driftBoost' || type === 'nitro' || type === 'skill') { impact = 1; shake = Math.max(shake, type === 'go' ? 1 : 0.7); drift.burstBricks(k, type === 'go' ? 22 : 12, type === 'go' ? 1.25 : 1, 'boost'); shock.position.set(k.pos.x, floor + 0.05, k.pos.z); ringMat.uniforms.uFloorY.value = floor; ringMat.uniforms.uColor.value.setHex(COLORS[(data.tier || 1) % 4]); shockT = 0; }
      else if (type === 'jump') drift.burstArc(k, 18, 1.0);
      else if (type === 'trickLanded') { impact = 1; shake = 1; drift.burstBricks(k, 34, 1.25, 'jump'); spawnBurst(p, floor, 30, 1.2); }
      else if (type === 'itemPickup') { spawnBurst(new THREE.Vector3(data.box.x, data.box.y + 0.6, data.box.z), world.surfaceY(data.box.x, data.box.z, data.box.s, data.box.y), 26, 0.9); drift.burstBricks(k, 10, 0.8, 'jump'); }
      else if (type === 'wall' || type === 'bump' || type === 'rocketHit' || type === 'trapHit') { spawnBurst(p, floor, type === 'rocketHit' ? 34 : 14, type === 'rocketHit' ? 1.3 : 0.8); drift.burstBricks(k, type === 'rocketHit' ? 18 : 6, 0.9, 'hit'); shake = Math.max(shake, type === 'rocketHit' ? 1 : 0.45); }
      else if (type === 'pad') { world.triggerPad?.(data.pad.id); impact = Math.max(impact, 0.75); drift.burstBricks(k, 14, 1.0, 'boost'); }
      else if (type === 'gate') { world.gatePulse?.(data.gate.id); spawnBurst(p, floor, data.high ? 30 : 16, 1); impact = Math.max(impact, data.high ? 1 : 0.55); }
      else if (type === 'shield' || type === 'shieldBlock' || type === 'reflect') shieldHit = 1;
      else if (type === 'land') { drift.burstBricks(k, 10, 0.7, 'hit'); shake = Math.max(shake, 0.35); }
    },
    update(dt, time, { karts = [], mood = 'day', paused = false, floorY = 0, cameraShake = true } = {}) {
      for (const k of karts) {
        attachKart(k);
        const speed = Math.hypot(k.vx, k.vz), boost = k.boostT > 0;
        // Continuous cartridge signature: small bricks leave the rear wheels on ballistic arcs
        // while a real boost is active; they stay outside the tail silhouette and bend clear.
        if (boost && !paused) {
          if (!boostBrickClock.has(k)) drift.burstArc(k, 16, 1.0);
          const clock = (boostBrickClock.get(k) || 0) + dt * 26;
          const count = Math.floor(clock); boostBrickClock.set(k, clock - count);
          if (count > 0) drift.burstBricks(k, count, 0.9, 'boost');
        } else boostBrickClock.delete(k);
        jets.get(k).update(dt, { time, boost, thrustTarget: Math.min(1, 0.55 + (k.boostMul - 1) * 1.2), floorY: k.groundY ?? floorY, camera, driftTier: k.drift.active ? k.drift.tier : 0, speed });
        lights.get(k).update(dt, { mood, inTunnel: k.s > world.L * 0.38 && k.s < world.L * 0.52, braking: k.input.brake > 0.1 || boost, drifting: k.drift.active, floorY: k.groundY ?? floorY });
      }
      drift.update(paused ? 0 : dt, time, karts, { rain: mood === 'rain' });
      updateBurst(paused ? 0 : dt);

      const player = karts.find((k) => k.isPlayer), boosting = !!player && player.boostT > 0 && !paused;
      if (boosting) speedLevel = Math.max(speedLevel, 0.78);
      speedLevel += ((boosting ? 1 : 0) - speedLevel) * Math.min(1, dt * (boosting ? 8 : 5));
      impact = Math.max(0, impact - dt * 3.2); shake = Math.max(0, shake - dt * 3.4);
      speedMesh.visible = speedLevel > 0.01 || impact > 0.01;
      speedMat.uniforms.uTime.value = time; speedMat.uniforms.uLevel.value = Math.min(1, speedLevel + impact * 0.5); speedMat.uniforms.uImpact.value = impact; speedMat.uniforms.uAspect.value = camera.aspect; speedMat.uniforms.uReduce.value = reduced ? 1 : 0;
      if (shockT < 1) { shockT = Math.min(1, shockT + dt * 2.4); ringMat.uniforms.uAge.value = shockT; shock.visible = shockT < 1; } else shock.visible = false;

      for (let i = 0; i < itemFx.length; i++) {
        const f = itemFx[i]; f.g.visible = f.b.active;
        if (!f.b.active) continue;
        f.halo.material.uniforms.uTime.value = time + i; f.orbit.rotation.z = time * 1.6 + i; f.orbit.rotation.y = time * 0.7;
        for (let s = 0; s < 3; s++) { const a = time * 1.9 + s * 2.094 + i; f.stars[s].position.set(Math.cos(a) * 1.05, 0.75 + Math.sin(a * 1.7) * 0.18, Math.sin(a) * 1.05); f.stars[s].rotation.y = a; }
      }

      if (player && player.shieldT > 0) {
        const d = player.rig.dim; shield.visible = true; shield.position.set(player.pos.x, player.pos.y + 0.62, player.pos.z); shield.scale.set(d.halfTrack + 0.62, 1.08, d.halfLen + 0.62);
        const blink = player.shieldT < 1 ? 0.94 + Math.sin(time * 22) * 0.03 : 1; shield.scale.multiplyScalar(blink);
        shield.material.uniforms.uTime.value = time; shield.material.uniforms.uAlpha.value = Math.min(1, player.shieldT * 4);
      } else shield.visible = false;
      shieldHit *= Math.exp(-dt * 4); shield.material.uniforms.uHit.value = shieldHit;
      api.shake = cameraShake && !reduced ? shake : 0;
    },
    shake: 0,
  };
  return api;
}
