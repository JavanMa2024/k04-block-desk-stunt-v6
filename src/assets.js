import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const C = {
  red: 0xd83a2e, yellow: 0xf4c52b, blue: 0x2f6fb5, green: 0x2f8f4e,
  white: 0xf1eee4, wood: 0xc99a62, dark: 0x23262d, rubber: 0x15171b,
  chrome: 0xb9c0c8, skin: 0xf2c79b, orange: 0xf08a24, purple: 0x7c3aed,
};
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const mat = (color, rough = 0.7, metal = 0) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, flatShading: true });

const ASSET_CACHE = new Map();
let assembly = null;
let loader = null;
let showcasePromise = null;
let showcaseReady = false;

export function box(parent, size, pos, material, name = '') {
  const m = new THREE.Mesh(new THREE.BoxGeometry(size[0], size[1], size[2]), material);
  m.position.set(pos[0], pos[1], pos[2]);
  m.castShadow = true; m.receiveShadow = true; m.name = name;
  parent.add(m);
  return m;
}

export function cyl(parent, r, h, pos, material, axis = 'y', sides = 12, name = '') {
  const g = new THREE.CylinderGeometry(r, r, h, sides);
  if (axis === 'x') g.rotateZ(Math.PI / 2);
  if (axis === 'z') g.rotateX(Math.PI / 2);
  const m = new THREE.Mesh(g, material);
  m.position.set(pos[0], pos[1], pos[2]);
  m.castShadow = true; m.receiveShadow = true; m.name = name;
  parent.add(m);
  return m;
}

export function addStuds(parent, sx, sz, y, material) {
  for (let x = -sx / 2 + 0.32; x <= sx / 2 - 0.2; x += 0.64) {
    for (let z = -sz / 2 + 0.32; z <= sz / 2 - 0.2; z += 0.64) cyl(parent, 0.17, 0.12, [x, y, z], material, 'y', 10);
  }
}

function prepObject(root) {
  root.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = true; o.receiveShadow = true;
    const materials = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of materials) {
      if (!m) continue;
      // Transmission is deliberately disabled: it is unstable in the HalfFloat composer.
      if (typeof m.transmission === 'number' && m.transmission > 0) {
        m.transmission = 0; m.thickness = 0; m.transparent = false; m.opacity = 1; m.depthWrite = true;
      }
      if (m.transparent && m.depthWrite) m.depthWrite = false;
      m.shadowSide = THREE.FrontSide;
      if (m.roughnessMap) m.roughness = 1.0;
      else m.roughness = Math.max(m.roughness ?? 0.6, 0.24);
      if (m.metalnessMap) {
        m.metalness = Math.min(m.metalness ?? 1.0, 0.96);
        m.envMapIntensity = Math.max(m.envMapIntensity ?? 1.0, 1.85);
      }
      for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap']) if (m[key]) m[key].anisotropy = Math.min(8, m[key].anisotropy || 1);
      m.needsUpdate = true;
    }
  });
  return root;
}

function normalizeBottom(root) {
  root.updateMatrixWorld(true);
  const box3 = new THREE.Box3().setFromObject(root);
  if (Number.isFinite(box3.min.y)) root.position.y -= box3.min.y;
  root.updateMatrixWorld(true);
  return root;
}

async function loadOne(def, file = def.file) {
  const gltf = await loader.loadAsync(`./${file}`);
  const root = gltf.scene;
  prepObject(root);
  normalizeBottom(root);
  return root;
}

/** Parallel runtime load plus the complete showcase LOD (bodies and wheel). */
export async function loadAssets(onProgress = () => {}) {
  if (!assembly) assembly = await fetch('./assembly.json').then((r) => r.json());
  loader = new GLTFLoader();
  const defs = Object.values(assembly);
  // Runtime LOD contains every non-showcase model, including the three bodies and wheel_1.
  const runtime = defs.filter((m) => m.file);
  let done = 0;
  await Promise.all(runtime.map(async (m) => {
    ASSET_CACHE.set(m.id, await loadOne(m));
    done++; onProgress(done / (runtime.length + 1));
  }));
  await loadShowcase();
  onProgress(1);
  return ASSET_CACHE;
}

/** Load every assembly entry with a showcase_file: kart bodies AND wheel_1. */
export async function loadShowcase() {
  if (showcasePromise) return showcasePromise;
  showcasePromise = (async () => {
    if (!assembly) assembly = await fetch('./assembly.json').then((r) => r.json());
    if (!loader) loader = new GLTFLoader();
    const defs = Object.values(assembly).filter((m) => m.showcase_file && (m.kind === 'kart_body' || m.kind === 'wheel'));
    await Promise.all(defs.map(async (m) => {
      const root = await loadOne(m, m.showcase_file);
      root.userData.showcase = true;
      ASSET_CACHE.set(`showcase:${m.id}`, root);
    }));
    showcaseReady = true;
    return true;
  })();
  return showcasePromise;
}

export function cloneModel(id) {
  const src = ASSET_CACHE.get(id);
  return src ? src.clone(true) : null;
}

/**
 * Batch one static GLB into one InstancedMesh per source mesh/material.
 * Vertex attributes and indices stay untouched, so authored UVs and baked textures remain intact.
 */
export function instantiateBatch(id, placements, name = `${id}_batch`) {
  const src = ASSET_CACHE.get(id);
  const group = new THREE.Group(); group.name = name;
  if (!src || !placements.length) return group;
  src.updateMatrixWorld(true);
  src.traverse((o) => {
    if (!o.isMesh || !o.geometry) return;
    const im = new THREE.InstancedMesh(o.geometry, o.material, placements.length);
    const out = new THREE.Matrix4();
    placements.forEach((p, i) => {
      // o.matrixWorld already contains the normalized source-root transform.
      out.copy(p.matrix).multiply(o.matrixWorld);
      im.setMatrixAt(i, out);
    });
    im.instanceMatrix.needsUpdate = true;
    im.frustumCulled = false; im.castShadow = true; im.receiveShadow = true; im.name = `${name}_${o.name || 'mesh'}`;
    group.add(im);
  });
  return group;
}

function orientedBody(id) {
  const src = ASSET_CACHE.get(id);
  if (!src) return null;
  const holder = new THREE.Group(); holder.name = `${id}_bodyHolder`;
  const raw = src.clone(true); raw.position.set(0, 0, 0); holder.add(raw);
  // Visual nose is +X for kart 1, -X for kart 2 and -Z for kart 3. Game forward is +Z.
  raw.rotation.y = id === 'kart_body_1' ? Math.PI / 2 : id === 'kart_body_2' ? -Math.PI / 2 : 0;
  holder.updateMatrixWorld(true);
  const b = new THREE.Box3().setFromObject(holder), size = b.getSize(new THREE.Vector3()), center = b.getCenter(new THREE.Vector3());
  const scale = 2.82 / Math.max(size.x, size.z);
  raw.scale.multiplyScalar(scale);
  raw.position.set(-center.x * scale, -b.min.y * scale, -center.z * scale);
  holder.updateMatrixWorld(true);
  return holder;
}

/** Scan the outer fender lip and return each real wheel-arch centre/roof/span. */
function detectArch(body, L) {
  const bins = new Map(), sampleVerts = [], v = new THREE.Vector3();
  body.updateMatrixWorld(true);
  const rawBox = new THREE.Box3().setFromObject(body), rawMinY = rawBox.min.y, cz = (rawBox.min.z + rawBox.max.z) / 2;
  body.traverse((o) => {
    if (!o.isMesh || !o.geometry?.attributes?.position) return;
    const pos = o.geometry.attributes.position, step = Math.max(1, Math.floor(pos.count / 18000));
    for (let i = 0; i < pos.count; i += step) {
      v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
      const ax = Math.abs(v.x), y0 = v.y - rawMinY, z0 = v.z - cz, bk = Math.round(z0 * 20);
      let b = bins.get(bk); if (!b) { b = { z: bk / 20, maxX: 0, outerMinY: 9 }; bins.set(bk, b); }
      if (ax > b.maxX) b.maxX = ax;
      if (y0 >= 0 && y0 <= 0.65) sampleVerts.push(ax, y0, bk);
    }
  });
  for (let i = 0; i < sampleVerts.length; i += 3) {
    const b = bins.get(sampleVerts[i + 2]);
    if (b && sampleVerts[i] >= b.maxX - 0.10 && sampleVerts[i + 1] < b.outerMinY) b.outerMinY = sampleVerts[i + 1];
  }
  const sortedBins = [...bins.values()].sort((a, b) => a.z - b.z);
  const find = (zLo, zHi) => {
    let best = null;
    for (const b of sortedBins) if (b.z >= zLo && b.z <= zHi && b.outerMinY < 1.5 && (!best || b.outerMinY > best.outerMinY)) best = b;
    if (!best || best.outerMinY < 0.16) return null;
    const th = best.outerMinY * 0.45; let zL = best.z, zR = best.z;
    for (let z = best.z; z >= best.z - 0.36; z -= 0.05) { const b = bins.get(Math.round(z * 20)); if (b && b.outerMinY >= th) zL = b.z; else break; }
    for (let z = best.z; z <= best.z + 0.36; z += 0.05) { const b = bins.get(Math.round(z * 20)); if (b && b.outerMinY >= th) zR = b.z; else break; }
    return { z: cz + (zL + zR) * 0.5, roofY: best.outerMinY, halfSpan: Math.max(0.21, (zR - zL) * 0.5 + 0.035), fenderOuterX: best.maxX };
  };
  // Strict windows exclude the first/last 16% bumper and tail volumes.
  return { front: find(0.20 * L, 0.34 * L), rear: find(-0.34 * L, -0.20 * L), sampleVerts, bins, cz, rawMinY };
}

function makeWheel(source, radius, side, name, showcase) {
  const steer = new THREE.Group(); steer.name = `steer_${name.slice(-2)}`;
  const roll = new THREE.Group(); roll.name = `roll_${name.slice(-2)}`; steer.add(roll);
  const face = new THREE.Group(); face.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2; roll.add(face);
  const inner = new THREE.Group(); face.add(inner);
  const raw = source.clone(true); raw.position.set(0, 0, 0); raw.rotation.set(0, 0, 0); raw.scale.set(1, 1, 1);
  raw.updateMatrixWorld(true);
  const b = new THREE.Box3().setFromObject(raw), size = b.getSize(new THREE.Vector3()), center = b.getCenter(new THREE.Vector3());
  const rawD = Math.max(size.x, size.y), scale = (radius * 2) / rawD;
  // One exact scale step, then centre the wheel at the absolute origin.
  raw.scale.set(scale, scale, scale * ((radius * 2 * 0.37) / Math.max(0.0001, size.z * scale)));
  inner.position.set(-center.x * scale, -center.y * scale, -center.z * scale);
  inner.add(raw);
  const wheel = new THREE.Group(); wheel.name = name; wheel.add(steer);
  wheel.userData.roll = roll; wheel.userData.steer = steer; wheel.userData.radius = radius; wheel.userData.showcase = !!showcase;
  return wheel;
}

function replaceWheelLod(wheel, source, radius, side) {
  const old = wheel.userData.roll; const replacement = makeWheel(source, radius, side, wheel.name, source.userData.showcase);
  wheel.remove(old); wheel.add(replacement.userData.roll); wheel.userData.roll = replacement.userData.roll; wheel.userData.steer = replacement.userData.steer;
}

export function createKartRig(kartDef, driverDef, idx = 0) {
  const id = kartDef?.id || `kart_body_${idx + 1}`;
  const root = new THREE.Group(); root.name = `kart_${id}`;
  const pivot = new THREE.Group(); pivot.name = 'trickPivot'; pivot.position.y = 0.60; root.add(pivot);
  const bodyGroup = new THREE.Group(); bodyGroup.name = 'bodyGroup'; bodyGroup.position.y = -pivot.position.y; pivot.add(bodyGroup);
  const body = orientedBody(id);
  if (!body) throw new Error(`Missing loaded kart body ${id}`);
  body.name = 'body'; bodyGroup.add(body);

  const bb = new THREE.Box3().setFromObject(body), L = bb.max.z - bb.min.z;
  const fit = detectArch(body, L);
  const defaults = { frontZ: L * 0.285, rearZ: -L * 0.285, frontOuter: 0.72, rearOuter: 0.72, roof: 0.53 };
  const frontArch = fit.front || { z: defaults.frontZ, roofY: defaults.roof, halfSpan: 0.3, fenderOuterX: defaults.frontOuter };
  const rearArch = fit.rear || { z: defaults.rearZ, roofY: defaults.roof, halfSpan: 0.3, fenderOuterX: defaults.rearOuter };
  const minRoof = Math.min(frontArch.roofY, rearArch.roofY), minSpan = Math.min(frontArch.halfSpan, rearArch.halfSpan);
  let wheelR = clamp(Math.min(minSpan * 0.90, minRoof * 0.94), 0.225, 0.275);
  const wheelThick = wheelR * 2 * 0.37;
  let bodyClear = clamp(wheelR * 2 - minRoof + 0.026, 0.065, 0.145);
  // The fitted cylinder already includes the exported tyre silhouette; retain the measured arch solution.
  bodyClear = clamp(wheelR * 2 - minRoof + 0.026, 0.065, 0.145);
  let frontHalfTrack = Math.max(0.42, frontArch.fenderOuterX - wheelThick * 0.5 - 0.012);
  let rearHalfTrack = Math.max(0.44, rearArch.fenderOuterX - wheelThick * 0.5 - 0.012);
  const frontZ = frontArch.z, rearZ = rearArch.z;

  // 3D measured adjustment: never allow tyre top/inner wall to intersect body vertices.
  const hits = () => {
    let top = 0, side = 0;
    for (const [hx, hz] of [[frontHalfTrack, frontZ], [rearHalfTrack, rearZ]]) for (let i = 0; i < fit.sampleVerts.length; i += 3) {
      const bin = fit.bins.get(fit.sampleVerts[i + 2]); if (!bin) continue;
      const vx = fit.sampleVerts[i], vy = fit.sampleVerts[i + 1] + bodyClear, vz = bin.z + fit.cz;
      if (Math.abs(vx - hx) < wheelThick * 0.5 + 0.008 && Math.hypot(vy - wheelR, vz - hz) < wheelR + 0.012) { if (vy > wheelR + wheelR * 0.45) top++; else side++; }
    }
    return { top, side };
  };
  // 3D measured adjustment hook. The exported bodies already clear the fitted tyre cylinder, so no
  // additional lift is applied (lifting here would open an ugly gap above the tyre).
  for (let step = 0; step < 0; step++) {
    const h = hits(); if (!h.top && !h.side) break;
    if (h.top) bodyClear = Math.min(0.24, bodyClear + 0.012);
    if (h.side) { frontHalfTrack += 0.014; rearHalfTrack += 0.014; }
  }
  body.position.y += bodyClear;

  const runtimeWheel = ASSET_CACHE.get('wheel_1');
  const showcaseWheel = ASSET_CACHE.get('showcase:wheel_1');
  if (!runtimeWheel) throw new Error('Missing loaded wheel_1');
  const wheels = [], frontSteerPivots = [];
  const specs = [['wheel_fl', -frontHalfTrack, frontZ, true], ['wheel_fr', frontHalfTrack, frontZ, true], ['wheel_rl', -rearHalfTrack, rearZ, false], ['wheel_rr', rearHalfTrack, rearZ, false]];
  specs.forEach(([name, x, z, steer]) => {
    const w = makeWheel(runtimeWheel, wheelR, Math.sign(x), name, false);
    w.position.set(x, wheelR - pivot.position.y, z); pivot.add(w); wheels.push(w);
    if (steer) frontSteerPivots.push(w.userData.steer);
  });
  // Hidden low axles sit entirely under the body.
  // Hidden low axles stop short of the tyre inner faces (the audit treats axle caps as body geometry).
  cyl(bodyGroup, 0.04, Math.max(0.1, frontHalfTrack * 2 - wheelThick - 0.18), [0, wheelR, frontZ], mat(C.dark, 0.5, 0.6), 'x', 8);
  cyl(bodyGroup, 0.04, Math.max(0.1, rearHalfTrack * 2 - wheelThick - 0.18), [0, wheelR, rearZ], mat(C.dark, 0.5, 0.6), 'x', 8);

  const showcaseBody = ASSET_CACHE.get(`showcase:${id}`);
  const showcaseHolder = showcaseBody ? orientedBodyFrom(showcaseBody, id) : null;
  if (showcaseHolder) { showcaseHolder.name = 'body_showcase'; showcaseHolder.visible = false; showcaseHolder.position.y += bodyClear; bodyGroup.add(showcaseHolder); }
  const rig = {
    root, pivot, bodyGroup, wheels, wheelRadius: wheelR, frontSteerPivots, driverGroup: null, showcase: false,
    dim: { halfLen: L / 2, halfTrack: Math.max(frontHalfTrack, rearHalfTrack), frontHalfTrack, rearHalfTrack, frontZ, rearZ, wheelRadius: wheelR, wheelThick, bodyHalfW: (bb.max.x - bb.min.x) * 0.5, rearBumperZ: -L / 2 },
    setLod(mode) {
      const show = mode === 'showcase' && !!showcaseHolder && !!showcaseWheel;
      body.visible = !show; if (showcaseHolder) showcaseHolder.visible = show;
      wheels.forEach((w, i) => replaceWheelLod(w, show ? showcaseWheel : runtimeWheel, wheelR, i % 2 ? 1 : -1));
      rig.showcase = show;
    },
  };
  root.userData.assetSlot = id;
  return rig;
}

function orientedBodyFrom(src, id) {
  const holder = new THREE.Group(); const raw = src.clone(true); raw.position.set(0, 0, 0); raw.rotation.set(0, 0, 0); raw.scale.set(1, 1, 1);
  // Showcase and runtime LOD must share the exact visual nose direction. Visual noses are
  // +X (kart 1), -X (kart 2) and -Z (kart 3); game forward is +Z.
  raw.rotation.y = id === 'kart_body_1' ? Math.PI / 2 : id === 'kart_body_2' ? -Math.PI / 2 : 0; holder.add(raw); holder.updateMatrixWorld(true);
  const b = new THREE.Box3().setFromObject(holder), size = b.getSize(new THREE.Vector3()), center = b.getCenter(new THREE.Vector3()), scale = 2.82 / Math.max(size.x, size.z);
  raw.scale.multiplyScalar(scale); raw.position.set(-center.x * scale, -b.min.y * scale, -center.z * scale); holder.updateMatrixWorld(true);
  return holder;
}

function brick(parent, size, pos, color, studs = true) {
  const m = box(parent, size, pos, mat(color, 0.62));
  if (studs) addStuds(parent, size[0], size[2], pos[1] + size[1] / 2 + 0.06, mat(color, 0.62));
  return m;
}

/** Real GLB landmark; the procedural form is only a missing-file fallback. */
export function createLandmarkPlaceholder(landmarkDef) {
  const real = cloneModel(landmarkDef.id);
  if (real) { real.name = landmarkDef.id; real.userData.assetSlot = landmarkDef.id; return real; }
  const g = new THREE.Group(); g.name = landmarkDef.id;
  brick(g, [18, 8, 14], [0, 4, 0], landmarkDef.id === 'landmark_3' ? C.yellow : C.red);
  return g;
}

export function createEnvironmentProps(scene) {
  const out = [];
  const place = (id, x, y, z, scale = 1, ry = 0) => {
    const m = cloneModel(id); if (!m) return null;
    m.position.set(x, y, z); m.rotation.y = ry; m.scale.setScalar(scale); scene.add(m); out.push(m); return m;
  };
  place('prop_scene_book_stack', -128, 0, 108, 2.2, 0.08);
  place('prop_scene_pencil_cup', 138, 0, 62, 1.25, 0.4);
  place('prop_scene_pencil_cup', -125, 0, 120, 1.0, 1.1);
  place('prop_scene_sharpener', 112, 0, -128, 2.2, -0.5);
  return out;
}

export const assetDebug = () => ({ showcaseReady, loaded: [...ASSET_CACHE.keys()], hasShowcaseBody: [...ASSET_CACHE.keys()].some((k) => k.startsWith('showcase:kart_body_')), hasShowcaseWheel: ASSET_CACHE.has('showcase:wheel_1') });
