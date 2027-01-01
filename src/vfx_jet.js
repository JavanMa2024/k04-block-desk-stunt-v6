import * as THREE from 'three';

const PALETTE = [new THREE.Color('#ef4444'), new THREE.Color('#facc15'), new THREE.Color('#3b82f6')];
const JET_VERT = /* glsl */`
  varying vec3 vLocal;
  void main() {
    vLocal = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
const JET_FRAG = /* glsl */`
  precision highp float;
  uniform vec3 uCamLocal;
  uniform float uTime;
  uniform float uThrust;
  uniform float uBoxY;
  uniform float uBoxH;
  uniform float uBoxW;
  uniform float uBoxL;
  varying vec3 vLocal;

  float hash3(vec3 p) {
    p = fract(p * vec3(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yxz + 33.33);
    return fract((p.x + p.y) * p.z);
  }
  float noise3(vec3 p) {
    vec3 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = mix(hash3(i), hash3(i + vec3(1.0, 0.0, 0.0)), f.x);
    float b = mix(hash3(i + vec3(0.0, 1.0, 0.0)), hash3(i + vec3(1.0, 1.0, 0.0)), f.x);
    float c = mix(hash3(i + vec3(0.0, 0.0, 1.0)), hash3(i + vec3(1.0, 0.0, 1.0)), f.x);
    float d = mix(hash3(i + vec3(0.0, 1.0, 1.0)), hash3(i + vec3(1.0, 1.0, 1.0)), f.x);
    return mix(mix(a, b, f.y), mix(c, d, f.y), f.z);
  }
  float fbm3(vec3 p) {
    float s = 0.0, a = 0.5;
    for (int i = 0; i < 4; i++) { s += a * noise3(p); p = p * 2.03 + vec3(7.1, 3.7, 5.3); a *= 0.5; }
    return s;
  }
  vec2 boxHit(vec3 ro, vec3 rd) {
    vec3 inv = 1.0 / rd;
    vec3 t0 = (-0.5 - ro) * inv;
    vec3 t1 = (0.5 - ro) * inv;
    vec3 lo = min(t0, t1), hi = max(t0, t1);
    return vec2(max(max(lo.x, lo.y), lo.z), min(min(hi.x, hi.y), hi.z));
  }
  vec3 palette(float t) {
    vec3 a = vec3(0.937, 0.267, 0.267);
    vec3 b = vec3(0.980, 0.800, 0.082);
    vec3 c = vec3(0.231, 0.510, 0.965);
    float k = fract(t) * 3.0;
    if (k < 1.0) return mix(a, b, smoothstep(0.0, 1.0, k));
    if (k < 2.0) return mix(b, c, smoothstep(1.0, 2.0, k));
    return mix(c, a, smoothstep(2.0, 3.0, k));
  }
  void main() {
    vec3 rd = normalize(vLocal - uCamLocal);
    vec2 hit = boxHit(uCamLocal, rd);
    float tNear = max(hit.x, 0.0), tFar = hit.y;
    if (tFar <= tNear) discard;
    float stepLen = (tFar - tNear) / 22.0;
    vec3 acc = vec3(0.0);
    float alpha = 0.0;
    for (int i = 0; i < 22; i++) {
      float t = tNear + (float(i) + 0.5) * stepLen;
      vec3 p = uCamLocal + rd * t;
      vec3 q = p * vec3(uBoxW, uBoxH, uBoxL);
      float axial = (0.5 - p.z) * uBoxL;
      float u = axial / max(uBoxL, 0.001);
      // Quantising the turbulence produces the cartridge's pixel-brick flame instead of a soft fire.
      vec3 cell = floor(vec3(q.x * 8.0, q.y * 8.0, (axial + uTime * 9.0) * 6.0)) / vec3(8.0, 8.0, 6.0);
      float turb = fbm3(cell * 2.2 + vec3(0.0, 0.0, uTime * 1.7));
      float radius = mix(0.125, 0.30, pow(max(u, 0.0001), 0.72));
      float dL = length(vec2(q.x + 0.30, q.y));
      float dR = length(vec2(q.x - 0.30, q.y));
      float d = min(dL, dR);
      float body = 1.0 - smoothstep(radius * 0.42, radius, d + (turb - 0.5) * 0.12);
      float throat = exp(-axial * 13.0) * (1.0 - smoothstep(0.07, 0.17, d));
      float core = (1.0 - smoothstep(0.022, 0.075, d)) * (1.0 - smoothstep(0.18, 0.92, u));
      float diamond = exp(-pow(max(abs(sin(axial * 7.5 - uTime * 2.0)), 0.0001), 18.0) * 0.5) * (1.0 - smoothstep(0.03, radius * 0.72, d));
      float tail = 1.0 - smoothstep(0.50, 1.0, u);
      float floorFade = smoothstep(uBoxY + 0.015, uBoxY + 0.20, uBoxY + p.y * uBoxH);
      float dens = (body * 1.15 + throat * 2.4 + core * 4.2 + diamond * 1.7) * tail * floorFade * uThrust;
      if (dens > 0.004) {
        float band = floor((axial * 2.2 + turb * 1.2) * 2.0) / 4.0;
        vec3 col = palette(band + step(0.0, q.x) * 0.16);
        col = mix(col, vec3(1.0, 0.985, 0.92), clamp(throat + core + diamond * 0.7, 0.0, 1.0));
        float a = 1.0 - exp(-dens * stepLen * 11.0);
        acc += (1.0 - alpha) * col * a * 2.6;
        alpha += (1.0 - alpha) * a;
      }
    }
    float lum = dot(acc, vec3(0.299, 0.587, 0.114));
    acc = acc / (1.0 + lum * 0.28);
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(acc, alpha * 0.92);
  }
`;

function ringMaterial(color) {
  return new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
}

/** Dual volumetric block jets, three travelling shock rings and per-wheel charge accents. */
export function createJetSystem(rig) {
  const d = rig.dim || {};
  const rearZ = Number(d.rearBumperZ != null ? d.rearBumperZ : -1.35);
  const wheelR = Number(d.wheelRadius || 0.26);
  const group = new THREE.Group();
  group.name = 'vfx_block_jet';
  rig.root.add(group);

  const uniforms = {
    uCamLocal: { value: new THREE.Vector3() }, uTime: { value: 0 }, uThrust: { value: 0 },
    uBoxY: { value: 0 }, uBoxH: { value: 0.88 }, uBoxW: { value: 1.5 }, uBoxL: { value: 2.0 },
  };
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.ShaderMaterial({
    uniforms, vertexShader: JET_VERT, fragmentShader: JET_FRAG, transparent: true, depthTest: true, depthWrite: false,
    side: THREE.FrontSide, blending: THREE.NormalBlending,
  }));
  mesh.name = 'vfx_jet_0';
  mesh.frustumCulled = false;
  mesh.visible = false;
  mesh.renderOrder = 6;
  group.add(mesh);

  // Thin geometric rings: centre stays open so the twin jets and kart tail remain readable.
  const machRings = [];
  for (let i = 0; i < 3; i++) {
    // Each shock station is a pair of compact rings, one per exhaust, so the two jets stay distinct.
    const ring = new THREE.Group();
    ring.name = `mach_ring_${i}`;
    ring.userData.material = ringMaterial(PALETTE[i].clone().multiplyScalar(1.5));
    for (const sx of [-1, 1]) {
      const loop = new THREE.Mesh(new THREE.TorusGeometry(1, 0.12, 6, 24), ring.userData.material);
      loop.position.x = sx * 0.30;
      ring.add(loop);
    }
    ring.visible = false;
    ring.renderOrder = 7;
    group.add(ring);
    machRings.push(ring);
  }

  const accents = createKartAccentsEngine(rig, group);
  const inv = new THREE.Matrix4();
  let thrust = 0;
  const tmp = new THREE.Vector3();

  return {
    group, mesh, machRings, accents,
    update(dt, { time = 0, boost = false, thrustTarget = 0, floorY = 0, camera, driftTier = 0, speed = 0 } = {}) {
      accents.update(dt, { time, driftTier, speed, boost });
      // Ignition must read on the very first captured frame; then ease to the requested thrust.
      if (boost) thrust = Math.max(thrust, 0.82);
      thrust += ((boost ? thrustTarget : 0) - thrust) * Math.min(1, dt * (boost ? 9 : 6));
      mesh.visible = thrust > 0.015;
      if (!mesh.visible) {
        for (const r of machRings) r.visible = false;
        return;
      }
      const length = 2.0 + thrust * 1.8;
      mesh.scale.set(uniforms.uBoxW.value, uniforms.uBoxH.value, length);
      mesh.position.set(0, wheelR + 0.24, rearZ - length * 0.5);
      mesh.updateMatrixWorld(true);
      inv.copy(mesh.matrixWorld).invert();
      uniforms.uCamLocal.value.copy(camera.position).applyMatrix4(inv);
      uniforms.uTime.value = time;
      uniforms.uThrust.value = thrust;
      uniforms.uBoxL.value = length;
      // The box centre in world space, used with the stepped sample height (never the box face).
      mesh.getWorldPosition(tmp);
      uniforms.uBoxY.value = tmp.y;
      uniforms.uBoxH.value = 0.88;

      const j = { machRings };
      for (let i = 0; i < j.machRings.length; i++) {
        const ring = j.machRings[i];
        const phase = (time * 1.55 + i / 3) % 1;
        const radius = 0.11 + phase * 0.05;
        ring.visible = thrust > 0.08;
        ring.position.set(0, wheelR + 0.24, rearZ - 0.30 - i * 0.27 - phase * 0.10);
        ring.scale.setScalar(radius);
        ring.rotation.z = time * (i % 2 ? -1.4 : 1.4) + i;
        ring.userData.material.opacity = Math.sin(Math.PI * phase) * 0.9 * thrust;
      }
      void floorY;
    },
    reset() {
      thrust = 0; mesh.visible = false; const j = { machRings }; for (const r of j.machRings) r.visible = false; accents.reset();
    },
  };
}

/** Thin wheel-edge arcs and charge blades. Kept outside the body and tail silhouette. */
export function createKartAccentsEngine(rig, parent) {
  const d = rig.dim || {};
  const wheelR = Number(d.wheelRadius || 0.26);
  const root = new THREE.Group();
  root.name = 'vfx-accents-sweeps';
  parent.add(root);
  const wheelArcs = [];
  const wheelSpecs = [
    [-d.frontHalfTrack, d.frontZ, -1], [d.frontHalfTrack, d.frontZ, 1],
    [-d.rearHalfTrack, d.rearZ, -1], [d.rearHalfTrack, d.rearZ, 1],
  ];
  const tiers = [0xef4444, 0xfacc15, 0x3b82f6];
  wheelSpecs.forEach(([x, z, side], wi) => {
    for (let k = 0; k < 3; k++) {
      const m = new THREE.Mesh(new THREE.TorusGeometry(wheelR * [1.34, 1.52, 1.72][k], [0.010, 0.012, 0.009][k], 5, 20, Math.PI * [0.62, 0.48, 0.34][k]), new THREE.MeshBasicMaterial({ color: tiers[k], transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
      m.name = `wheel_charge_arc_${wi}_${k}`;
      m.position.set(x + side * (d.wheelThick || 0.2) * 0.62, wheelR, z);
      m.rotation.y = Math.PI / 2;
      m.visible = false;
      root.add(m);
      wheelArcs.push({ m, k, wi });
    }
  });
  // Two short blades hug the outer rear corners; they never cross the centre tail gap.
  const blades = [];
  for (const side of [-1, 1]) {
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.03, 0.95), new THREE.MeshBasicMaterial({ color: tiers[1], transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending }));
    blade.name = `charge_blade_${side}`;
    blade.position.set(side * ((d.rearHalfTrack || 0.5) + 0.34), wheelR + 0.12, (d.rearZ || -0.8) - 0.28);
    blade.visible = false;
    root.add(blade);
    blades.push(blade);
  }
  return {
    root,
    update(dt, { time = 0, driftTier = 0, speed = 0, boost = false } = {}) {
      const active = (driftTier > 0 || boost) && speed > 6;
      for (const a of wheelArcs) {
        a.m.visible = active;
        if (!active) continue;
        const pulse = 0.5 + 0.5 * Math.sin(time * 13 + a.wi * 1.7 + a.k);
        a.m.material.color.setHex(tiers[Math.max(0, Math.min(2, driftTier - 1))]);
        a.m.material.opacity = (a.wi >= 2 ? 0.92 : 0.5) * (0.55 + pulse * 0.45);
        a.m.rotation.z = time * (a.k % 2 ? -7 : 7) * (0.6 + driftTier * 0.25) + a.wi;
      }
      for (let i = 0; i < blades.length; i++) {
        const b = blades[i];
        b.visible = active || boost;
        if (!b.visible) continue;
        const tier = Math.max(1, Math.min(3, driftTier));
        b.material.color.setHex(tiers[tier - 1]);
        b.material.opacity = active ? 0.55 + 0.35 * Math.sin(time * 18 + i) : 0.0;
        b.scale.z = 0.6 + tier * 0.25;
      }
    },
    reset() { for (const a of wheelArcs) a.m.visible = false; for (const b of blades) b.visible = false; },
  };
}
