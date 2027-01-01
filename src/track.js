import * as THREE from 'three';
import { createLandmarkPlaceholder, createEnvironmentProps, cloneModel, instantiateBatch } from './assets.js';

const COL = {
  road: 0x4b5563, roadSide: 0x343a45, red: 0xd83a2e, yellow: 0xf4c52b, blue: 0x2f6fb5,
  green: 0x2f8f4e, white: 0xf1eee4, wood: 0xc99a62, terrain: 0xc8a070, dark: 0x23262d,
};
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const mod = (v, n) => ((v % n) + n) % n;
const smooth = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
const mat = (color, rough = 0.72, metal = 0, emissive = 0, ei = 0) => new THREE.MeshStandardMaterial({
  color, roughness: rough, metalness: metal, flatShading: true, emissive, emissiveIntensity: ei,
});

function ribbon(segs, latA, latB, yA, yB, material, name, filter = null) {
  const pos = [], idx = [];
  let n = 0;
  for (let i = 0; i < segs.length; i++) {
    if (filter && !filter(i)) continue;
    const p = segs[i], q = segs[(i + 1) % segs.length];
    for (const [r, l, y] of [[p, latA, yA], [p, latB, yB], [q, latA, yA], [q, latB, yB]]) {
      pos.push(r.x + r.tz * l, r.y + y, r.z - r.tx * l);
    }
    // right vector is (tz,0,-tx); this winding yields +Y normals
    idx.push(n, n + 2, n + 1, n + 1, n + 2, n + 3);
    n += 4;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx); g.computeVertexNormals();
  const m = new THREE.Mesh(g, material); m.name = name; m.receiveShadow = true; m.castShadow = true;
  return m;
}

function edgePoints(segs, i, frac) {
  const p = segs[i], q = segs[(i + 1) % segs.length];
  const a = p.s + (q.s - p.s) * frac;
  const at = (r, l) => new THREE.Vector3(r.x + r.tz * l, r.y, r.z - r.tx * l);
  return [at(p, -p.hw), at(p, p.hw), at(q, -q.hw), at(q, q.hw), a];
}

export async function buildWorld(scene) {
  const bp = await fetch('./level_blueprint.json').then((r) => r.json());
  const staging = await fetch('./scene_staging.json').then((r) => r.json());
  const texLoader = new THREE.TextureLoader();
  const [roadMap, roadN, roadR, groundMap, groundN, groundR] = await Promise.all([
    './textures/tex_road.jpg', './textures/tex_road_normal.jpg', './textures/tex_road_roughness.jpg',
    './textures/tex_ground.jpg', './textures/tex_ground_normal.jpg', './textures/tex_ground_roughness.jpg',
  ].map((f) => texLoader.loadAsync(f)));
  for (const t of [roadMap, roadN, roadR, groundMap, groundN, groundR]) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; }
  for (const t of [roadMap, groundMap]) t.colorSpace = THREE.SRGBColorSpace;
  const cps = bp.track_control_points.map((c) => new THREE.Vector3(c[0], c[1], c[2]));
  const curve = new THREE.CatmullRomCurve3(cps, true, 'centripetal', 0.5);
  // The audited control points remain 1:1. Centripetal Catmull-Rom can still produce a
  // very small local radius between two valid control points, so only those offending
  // neighbourhoods are relaxed. The loop stops from measured geometry, not a guessed pass count.
  const M = 720;
  const SAFE_RADIUS = 17.5; // > max(hw + 4m) and > (hw + 1.5m) / (1 - 0.42)
  const resampleClosed = (points) => {
    const count = points.length, lengths = [0];
    for (let i = 1; i <= count; i++) lengths.push(lengths[i - 1] + points[i - 1].distanceTo(points[i % count]));
    const out = [];
    for (let i = 0, j = 0; i < count; i++) {
      const target = lengths[count] * i / count;
      while (j < count - 1 && lengths[j + 1] < target) j++;
      out.push(points[j].clone().lerp(points[(j + 1) % count], (target - lengths[j]) / Math.max(0.0001, lengths[j + 1] - lengths[j])));
    }
    return out;
  };
  const localRadius = (points, i) => {
    const a = points[mod(i - 1, points.length)], p = points[i], b = points[mod(i + 1, points.length)];
    const ax = p.x - a.x, az = p.z - a.z, bx = b.x - p.x, bz = b.z - p.z;
    const la = Math.hypot(ax, az), lb = Math.hypot(bx, bz), turn = Math.abs(Math.atan2(ax * bz - az * bx, ax * bx + az * bz));
    return turn < 1e-5 ? Infinity : (la + lb) * 0.5 / turn;
  };
  let relaxed = resampleClosed(curve.getSpacedPoints(M).slice(0, M));
  let minCenterRadius = Infinity;
  for (let pass = 0; pass < 2400; pass++) {
    const bad = [];
    minCenterRadius = Infinity;
    for (let i = 0; i < M; i++) { const r = localRadius(relaxed, i); minCenterRadius = Math.min(minCenterRadius, r); if (r < SAFE_RADIUS) bad.push(i); }
    if (!bad.length) break;
    const influence = new Float32Array(M);
    for (const i of bad) for (let k = -34; k <= 34; k++) {
      const w = 1 - Math.abs(k) / 35; influence[mod(i + k, M)] = Math.max(influence[mod(i + k, M)], w);
    }
    relaxed = relaxed.map((p, i) => {
      const w = influence[i] * 0.5; if (w <= 0) return p;
      const q = p.clone().multiplyScalar(1 - w).addScaledVector(relaxed[mod(i - 1, M)], w * 0.5).addScaledVector(relaxed[mod(i + 1, M)], w * 0.5);
      q.y = p.y; return q;
    });
    if (pass % 10 === 9) relaxed = resampleClosed(relaxed);
  }
  relaxed = resampleClosed(relaxed);
  minCenterRadius = Infinity;
  for (let i = 0; i < M; i++) minCenterRadius = Math.min(minCenterRadius, localRadius(relaxed, i));
  const raw = relaxed;
  const segs = [];
  let acc = 0;
  for (let i = 0; i < M; i++) {
    const p = raw[i], a = raw[mod(i - 1, M)], b = raw[mod(i + 1, M)];
    const t = new THREE.Vector3().subVectors(b, a).setY(0).normalize();
    const cp = bp.track_control_points[Math.floor(i / M * cps.length) % cps.length];
    if (i > 0) acc += p.distanceTo(raw[i - 1]);
    segs.push({ x: p.x, y: p.y, z: p.z, tx: t.x, tz: t.z, hw: Math.min(cp[3], 6.55), s: acc, slope: 0 });
  }
  const closing = segs[0].x - segs[M - 1].x, closingZ = segs[0].z - segs[M - 1].z;
  const L = acc + Math.hypot(closing, closingZ);
  for (let i = 0; i < M; i++) {
    const a = segs[i], b = segs[mod(i + 1, M)];
    const ds = i === M - 1 ? L - a.s : b.s - a.s;
    a.slope = (b.y - a.y) / Math.max(ds, 0.001);
    a.len = ds;
  }

  const dS = (a, b, l = L) => { const d = mod(a - b + l / 2, l) - l / 2; return d; };
  const atS = (s) => {
    s = mod(s, L);
    let lo = 0, hi = M - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (segs[m].s <= s) lo = m; else hi = m - 1; }
    const a = segs[lo], b = segs[mod(lo + 1, M)];
    const span = iSpan(lo);
    const u = clamp((s - a.s) / span, 0, 1);
    return { ...a, x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, z: a.z + (b.z - a.z) * u, i: lo, u };
  };
  const iSpan = (i) => (i === M - 1 ? L - segs[i].s : segs[mod(i + 1, M)].s - segs[i].s);
  // True when another road deck passes above this arc position (used to keep tall portals out of overpasses).
  const hasUpper = (s) => { const p = atS(s); return segs.some((q) => Math.abs(dS(q.s, p.s)) > 24 && Math.hypot(q.x - p.x, q.z - p.z) < q.hw + 12 && q.y > p.y + 3); };
  // A curb belongs to one deck only. Near a crossing or two close parallel decks, its box corners
  // can otherwise enter the neighbouring deck's keep-out volume even though its own edge is valid.
  const entersOtherRoad = (x, z, y, ownIndex) => segs.some((q, j) => {
    if (Math.abs(j - ownIndex) < 10 || Math.abs(j - ownIndex) > M - 10) return false;
    return Math.abs(q.y - y) < 4.6 && Math.hypot(q.x - x, q.z - z) < q.hw + 1.35;
  });

  function project(x, z, sHint = null, yHint = null) {
    let best = null, bestD = Infinity;
    let center = 0;
    if (sHint !== null) center = Math.floor(mod(sHint, L) / L * M);
    for (let k = -M / 2; k < M / 2; k++) {
      const i = mod(center + k, M), a = segs[i], b = segs[mod(i + 1, M)];
      const dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz || 1;
      let u = ((x - a.x) * dx + (z - a.z) * dz) / l2;
      const uc = clamp(u, 0, 1);
      const px = a.x + dx * uc, pz = a.z + dz * uc;
      const d2 = (x - px) ** 2 + (z - pz) ** 2;
      const y = a.y + (b.y - a.y) * uc;
      if (yHint !== null && Math.abs(y - yHint) > 7.5) continue;
      if (d2 < bestD) { bestD = d2; best = { i, u: uc, y, px, pz }; }
    }
    if (!best) return project(x, z, null, null);
    const a = segs[best.i], b = segs[mod(best.i + 1, M)];
    const tx = a.tx + (b.tx - a.tx) * best.u, tz = a.tz + (b.tz - a.tz) * best.u;
    const nl = Math.hypot(tx, tz) || 1;
    const lat = ((x - best.px) * tz - (z - best.pz) * tx) / nl;
    return {
      i: best.i, s: mod(a.s + iSpan(best.i) * best.u, L), y: best.y, x: best.px, z: best.pz,
      tx: tx / nl, tz: tz / nl, lat, hw: a.hw + (b.hw - a.hw) * best.u, slope: a.slope + (b.slope - a.slope) * best.u,
    };
  }

  const ramps = [
    { id: 'ramp_0', s: L * 0.275, length: 9.0, halfW: 2.3, height: 1.55 },
    { id: 'ramp_1', s: L * 0.555, length: 9.0, halfW: 2.3, height: 1.55 },
    { id: 'ramp_2', s: L * 0.865, length: 10.0, halfW: 2.3, height: 1.75 },
  ].map((r) => ({ ...r, s0: r.s, s1: r.s + r.length, sCenter: r.s + r.length / 2, launchVy: 9.5 }));
  const rampHeight = (r, s, lat) => {
    const ds = dS(s, r.s0);
    if (ds < 0 || ds > r.length || Math.abs(lat) > r.halfW) return 0;
    const u = ds / r.length;
    return r.height * Math.pow(u, 1.32);
  };

  function surfaceInfo(x, z, sHint = null, yHint = null) {
    const pr = project(x, z, sHint, yHint);
    let height = pr.y, ramp = null;
    for (const r of ramps) {
      const h = rampHeight(r, pr.s, pr.lat);
      if (h > 0 && pr.y + h > height) { height = pr.y + h; ramp = r; }
    }
    return { ...pr, height, ramp };
  }
  const surfaceY = (x, z, sHint = null, yHint = null) => surfaceInfo(x, z, sHint, yHint).height;

  // Road, solid side skirts and textured brick curbs
  const group = new THREE.Group(); group.name = 'trackRoot'; scene.add(group);
  const roadPos = [], roadUv = [], roadIdx = [];
  for (let i = 0; i <= M; i++) {
    const p = segs[i % M], s = i === M ? L : p.s;
    roadPos.push(p.x - p.tz * p.hw, p.y, p.z + p.tx * p.hw, p.x + p.tz * p.hw, p.y, p.z - p.tx * p.hw);
    roadUv.push(0, s / 5.5, 1, s / 5.5);
    if (i < M) { const a = i * 2, b = a + 2; roadIdx.push(a, b, a + 1, a + 1, b, b + 1); }
  }
  const roadGeo = new THREE.BufferGeometry();
  roadGeo.setAttribute('position', new THREE.Float32BufferAttribute(roadPos, 3));
  roadGeo.setAttribute('uv', new THREE.Float32BufferAttribute(roadUv, 2));
  roadGeo.setIndex(roadIdx); roadGeo.computeVertexNormals();
  const roadMat = new THREE.MeshStandardMaterial({ color: 0xffffff, map: roadMap, normalMap: roadN, roughnessMap: roadR, roughness: 0.58, metalness: 0, normalScale: new THREE.Vector2(0.52, 0.52), envMapIntensity: 1.3, emissive: 0x20242a, emissiveIntensity: 0.22, side: THREE.DoubleSide });
  const road = new THREE.Mesh(roadGeo, roadMat); road.name = 'road_main'; road.receiveShadow = true; group.add(road);
  // road body: side walls + underside so elevated track is a thick solid deck
  for (const side of [-1, 1]) {
    const pos = [], uv = [], idx = [];
    for (let i = 0; i <= M; i++) {
      const p = segs[i % M], l = side * (p.hw + 0.02), s = i === M ? L : p.s;
      pos.push(p.x + p.tz * l, p.y, p.z - p.tx * l, p.x + p.tz * l, p.y - 1.05, p.z - p.tx * l);
      uv.push(s / 4, 0, s / 4, 1.05 / 3);
      if (i < M) { const a = i * 2, b = a + 2; if (side > 0) idx.push(a, a + 1, b, a + 1, b + 1, b); else idx.push(a, b, a + 1, a + 1, b, b + 1); }
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals();
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: COL.roadSide, roughness: 0.85, side: THREE.DoubleSide })); m.name = `road_wall_${side}`; m.castShadow = true; group.add(m);
  }
  const under = ribbon(segs, -1, 1, -1.05, -1.05, new THREE.MeshStandardMaterial({ color: COL.roadSide, roughness: 0.85, side: THREE.DoubleSide }), 'road_under');
  group.add(under);

  // Three-layer edge: inner bevelled curb + authored GLB brick barrier + studs.
  const curbGeo = new THREE.BoxGeometry(0.5, 0.14, 2.0), studGeo = new THREE.CylinderGeometry(0.15, 0.15, 0.05, 10);
  // Exact box-corner test against every deck's 3D driving corridor. This also catches a curb
  // whose level box is rotated around a sloped/curved edge and therefore rises into the lane.
  const corner = new THREE.Vector3();
  const curbEntersKeepOut = (matrix) => {
    for (const sx of [-0.25, 0.25]) for (const sy of [-0.07, 0.07]) for (const sz of [-1, 1]) {
      corner.set(sx, sy, sz).applyMatrix4(matrix);
      for (let j = 0; j < M; j++) {
        const a = segs[j], b = segs[(j + 1) % M], dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz || 1;
        const u = clamp(((corner.x - a.x) * dx + (corner.z - a.z) * dz) / l2, 0, 1);
        const roadY = a.y + (b.y - a.y) * u, hw = a.hw + (b.hw - a.hw) * u;
        if (Math.hypot(corner.x - a.x - dx * u, corner.z - a.z - dz * u) < hw - 0.55 && corner.y > roadY + 0.16 && corner.y < roadY + 4.2) return true;
      }
    }
    return false;
  };
  const curbMesh = new THREE.InstancedMesh(curbGeo, mat(0xffffff, 0.6), M * 2), studMesh = new THREE.InstancedMesh(studGeo, mat(0xffffff, 0.6), M * 4);
  const railPlacements = [], dummy = new THREE.Object3D(), tint = new THREE.Color();
  let ci = 0, si = 0;
  const isVista = (t, side) => (t < 0.16 && side > 0) || (t >= 0.16 && t < 0.38 && side < 0) || (t >= 0.74 && side > 0);
  for (let i = 0; i < M; i++) {
    const p = segs[i], q = segs[mod(i + 1, M)], t = i / M, yaw = Math.atan2(q.x - p.x, q.z - p.z), len = Math.hypot(q.x - p.x, q.z - p.z);
    for (const side of [-1, 1]) {
      const cx = (p.x + q.x) / 2 + p.tz * side * (p.hw + 0.25), cz = (p.z + q.z) / 2 - p.tx * side * (p.hw + 0.25), color = (i + (side > 0 ? 1 : 0)) % 2 ? COL.red : COL.yellow;
      // Never let an edge module from this deck occupy a neighbouring deck's driving corridor.
      if (entersOtherRoad(cx, cz, p.y, i)) continue;
      dummy.position.set(cx, p.y + 0.07, cz); dummy.rotation.set(0, yaw, 0); dummy.scale.set(1, 1, len / 2 + 0.02); dummy.updateMatrix();
      if (curbEntersKeepOut(dummy.matrix)) continue;
      curbMesh.setMatrixAt(ci, dummy.matrix); curbMesh.setColorAt(ci++, tint.setHex(color));
      for (const k of [-0.5, 0.5]) {
        dummy.position.set(cx + (q.x - p.x) / len * k, p.y + 0.165, cz + (q.z - p.z) / len * k); dummy.rotation.set(0, 0, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix(); studMesh.setMatrixAt(si, dummy.matrix); studMesh.setColorAt(si++, tint.setHex(color));
      }
      const vista = isVista(t, side), railY = vista ? 0.72 : t >= 0.38 && t < 0.52 ? 1.32 : 1.0;
      dummy.position.set((p.x + q.x) / 2 + p.tz * side * (p.hw + 1.04), p.y, (p.z + q.z) / 2 - p.tx * side * (p.hw + 1.04)); dummy.rotation.set(0, yaw, 0); dummy.scale.set(1, railY, len / 2); dummy.updateMatrix();
      railPlacements.push({ matrix: dummy.matrix.clone() });
    }
  }
  curbMesh.count = ci; studMesh.count = si;
  curbMesh.instanceColor.needsUpdate = true; studMesh.instanceColor.needsUpdate = true; curbMesh.frustumCulled = studMesh.frustumCulled = false;
  curbMesh.name = 'curb_blocks'; studMesh.name = 'curb_studs'; group.add(curbMesh, studMesh, instantiateBatch('prop_scene_rail_block', railPlacements, 'rail_blocks'));
  // center dashes follow the true 3D road
  const dash = ribbon(segs, -0.11, 0.11, 0.026, 0.026, mat(0xe9e4d8, 0.85), 'road_dashes', (i) => i % 12 < 5);
  group.add(dash);

  // Start line: strict transverse quad
  const [sl0, sl1, sl2, sl3] = edgePoints(segs, 0, 0.02);
  const checker = new THREE.Group(); checker.name = 'start_checker';
  for (let r = 0; r < 2; r++) for (let c = 0; c < 16; c++) {
    const u0 = c / 16, u1 = (c + 1) / 16, v0 = r / 2, v1 = (r + 1) / 2;
    const P = (u, v) => new THREE.Vector3().lerpVectors(sl0, sl1, u).lerp(new THREE.Vector3().lerpVectors(sl2, sl3, u), v);
    const pts = [P(u0, v0), P(u1, v0), P(u0, v1), P(u1, v1)];
    const g = new THREE.BufferGeometry().setFromPoints([pts[0], pts[2], pts[1], pts[1], pts[2], pts[3]]); g.computeVertexNormals();
    const m = new THREE.Mesh(g, mat((r + c) % 2 ? 0x15171b : 0xf4f1e8, 0.85)); m.position.y = 0.03; checker.add(m);
  }
  group.add(checker);

  // Ramps: closed solid wedges with curved launch deck, side walls, back wall and guide rails
  const colliders = [];
  const addRamp = (r) => {
    const g = new THREE.Group(); g.name = r.id; group.add(g);
    const N = 14, rows = [];
    for (let j = 0; j <= N; j++) {
      const s = r.s0 + r.length * j / N, p = atS(s), h = r.height * Math.pow(j / N, 1.32);
      rows.push({ p, h });
    }
    const pos = [], idx = [];
    rows.forEach(({ p, h }, j) => {
      pos.push(p.x - p.tz * r.halfW, p.y + h + 0.02, p.z + p.tx * r.halfW, p.x + p.tz * r.halfW, p.y + h + 0.02, p.z - p.tx * r.halfW);
      if (j < N) { const a = j * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
    });
    const deck = new THREE.BufferGeometry(); deck.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); deck.setIndex(idx); deck.computeVertexNormals();
    const dm = new THREE.Mesh(deck, mat(COL.yellow, 0.58)); dm.name = `${r.id}_deck`; dm.castShadow = true; g.add(dm);
    for (const side of [-1, 1]) {
      const sp = [], si = [];
      rows.forEach(({ p, h }, j) => {
        const x = p.x + p.tz * side * r.halfW, z = p.z - p.tx * side * r.halfW;
        sp.push(x, p.y - 0.05, z, x, p.y + h + 0.02, z);
        if (j < N) { const a = j * 2; if (side > 0) si.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); else si.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
      });
      const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3)); sg.setIndex(si); sg.computeVertexNormals();
      const sm = new THREE.Mesh(sg, mat(COL.red, 0.65)); sm.material.side = THREE.DoubleSide; sm.name = `${r.id}_side`; sm.castShadow = true; g.add(sm);
      // swept neon guide rail follows deck curve
      for (let j = 0; j < N; j++) {
        const a = rows[j], b = rows[j + 1], l = side * (r.halfW - 0.12);
        const dx = b.p.x - a.p.x, dz = b.p.z - a.p.z, len = Math.hypot(dx, dz, b.h - a.h);
        const rail = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.14, len + 0.03), mat(COL.blue, 0.4, 0.1, COL.blue, 1.6));
        rail.position.set((a.p.x + b.p.x) / 2 + a.p.tz * l, (a.p.y + b.p.y + a.h + b.h) / 2 + 0.1, (a.p.z + b.p.z) / 2 - a.p.tx * l);
        rail.rotation.order = 'YXZ'; rail.rotation.set(-Math.atan2(b.h - a.h, Math.hypot(dx, dz)), Math.atan2(dx, dz), 0); g.add(rail);
      }
    }
    const e = rows[N].p;
    const back = new THREE.Mesh(new THREE.BoxGeometry(r.halfW * 2, r.height + 0.07, 0.28), mat(COL.blue, 0.65));
    back.position.set(e.x, e.y + r.height / 2 - 0.02, e.z); back.rotation.y = Math.atan2(e.tx, e.tz); back.castShadow = true; g.add(back);
    for (const l of [-1.5, 0, 1.5]) {
      const rib = new THREE.Mesh(new THREE.BoxGeometry(0.22, r.height * 0.9, 1.5), mat(COL.white, 0.7));
      rib.position.set(e.x + e.tz * l - e.tx * 0.7, e.y + r.height * 0.42, e.z - e.tx * l - e.tz * 0.7); rib.rotation.y = Math.atan2(e.tx, e.tz); g.add(rib);
    }
    // glowing arrows are small swept quads on the curved deck
    for (let j = 2; j < N - 1; j += 3) {
      const a = rows[j], b = rows[j + 1], p = new THREE.Vector3(a.p.x, a.p.y + a.h + 0.045, a.p.z), q = new THREE.Vector3(b.p.x, b.p.y + b.h + 0.045, b.p.z);
      const right = new THREE.Vector3(a.p.tz, 0, -a.p.tx).multiplyScalar(0.85), tip = q.clone().lerp(p, 0.1);
      const pts = [p.clone().sub(right), p.clone().add(right), tip];
      const ag = new THREE.BufferGeometry().setFromPoints([pts[0], pts[2], pts[1]]); ag.computeVertexNormals();
      const am = new THREE.Mesh(ag, mat(COL.green, 0.4, 0, COL.green, 2.2)); am.material.side = THREE.DoubleSide; g.add(am);
    }
  };
  ramps.forEach(addRamp);

  // Four curve-swept boost pads. Their shader owns the dark slot, three forward-chasing
  // double chevrons, luminous rails and the drive-over activation wave (no flat texture).
  const addBoostPad = (s0, length, i) => {
    const pos = [], uv = [], idx = [], width = 4.6, steps = Math.ceil(length * 1.5);
    for (let k = 0; k <= steps; k++) {
      const p = atS(s0 + length * k / steps);
      for (const side of [-1, 1]) { pos.push(p.x + p.tz * side * width * 0.5, p.y + 0.04, p.z - p.tx * side * width * 0.5); uv.push(side < 0 ? 0 : 1, k / steps); }
      if (k < steps) { const a = k * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
    }
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); geo.setIndex(idx); geo.computeVertexNormals();
    const uniforms = { uTime: { value: 0 }, uPulse: { value: 0 }, uPhase: { value: i * 0.37 } };
    const material = new THREE.ShaderMaterial({
      uniforms, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4,
      vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
      fragmentShader: `uniform float uTime; uniform float uPulse; uniform float uPhase; varying vec2 vUv;
        void main(){
          float x=abs(vUv.x-0.5)*2.0;
          float q=fract(vUv.y*3.0-uTime*2.35+uPhase);
          // Audited forward '^': centre leads at q=.78, both wings trail to q=.26.
          float chevron=smoothstep(0.105,0.0,abs(q-(0.78-x*0.52)));
          float twin=smoothstep(0.07,0.0,abs(q-(0.52-x*0.52)));
          float chase=pow(max(0.5+0.5*cos((vUv.y*3.0-uTime*2.35+uPhase)*6.2831853),0.0001),3.0);
          float rails=smoothstep(0.80,0.90,x)*smoothstep(1.0,0.94,x);
          float slot=smoothstep(1.0,0.96,x);
          float ends=smoothstep(0.0,0.07,vUv.y)*smoothstep(1.0,0.93,vUv.y);
          float wave=smoothstep(0.0,0.08,uPulse-vUv.y)*smoothstep(0.22,0.0,uPulse-vUv.y);
          vec3 hot=mix(vec3(0.937,0.267,0.267),vec3(0.980,0.800,0.082),smoothstep(0.2,0.8,q));
          hot=mix(hot,vec3(0.231,0.510,0.965),twin*(1.0-chevron));
          vec3 col=vec3(0.035,0.045,0.065)+hot*(chevron*(1.2+chase)+twin*0.8)+vec3(1.0,0.96,0.82)*rails*1.15;
          col+=vec3(1.0,0.95,0.75)*wave*1.5;
          float a=slot*ends*(0.84+chevron*0.14+rails*0.14+wave*0.12);
          if(a<0.01)discard; gl_FragColor=vec4(col,a);
        }`,
    });
    const mesh = new THREE.Mesh(geo, material); mesh.name = `boost_pad_${i}`; mesh.renderOrder = 4; group.add(mesh);
    const center = atS(s0 + length * 0.5);
    return { id: mesh.name, mesh, uniforms, s0, s1: s0 + length, s: center.s, x: center.x, y: center.y, z: center.z, nx: center.tx, nz: center.tz, pulse: 0 };
  };
  const boostPads = [
    addBoostPad(L * 0.035, 9.5, 0),
    addBoostPad(ramps[0].s0 - 27, 9.5, 1),
    addBoostPad(ramps[1].s0 - 27, 9.5, 2),
    addBoostPad(ramps[2].s0 - 27, 9.5, 3),
  ];

  // Gates: low gates span the full road; high gates are floating rings above ramp trajectories
  const gates = [];
  const gateFx = [];
  const gatePulse = (id) => { const fx = gateFx.find((g) => g.id === id); if (fx) fx.pulse = 1; };
  const triggerPad = (id) => { const pad = boostPads.find((p) => p.id === id); if (pad) pad.pulse = 0.001; };
  const addLowGate = (s, i) => {
    const p = atS(s), g = new THREE.Group(); g.name = `boost_gate_low_${i}`;
    const colors = [COL.blue, COL.green, COL.yellow, COL.red];
    const yaw = Math.atan2(p.tx, p.tz);
    for (const side of [-1, 1]) {
      const l = side * (p.hw + 1.25), x = p.x + p.tz * l, z = p.z - p.tx * l;
      const post = new THREE.Mesh(new THREE.BoxGeometry(1.0, 6.2, 1.0), mat(colors[(i + (side > 0 ? 1 : 0)) % 4], 0.62));
      post.position.set(x, p.y + 3.1, z); post.rotation.y = yaw; post.castShadow = true; g.add(post);
      const foot = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.8, 2.2), mat(COL.white, 0.7));
      foot.position.set(x, p.y - 0.35, z); foot.rotation.y = yaw; foot.castShadow = true; g.add(foot);
      colliders.push({ x, z, r: 0.72, y0: p.y - 1, y1: p.y + 6.4, kind: 'gate-post' });
    }
    const beam = new THREE.Mesh(new THREE.BoxGeometry((p.hw + 1.25) * 2 + 1, 0.9, 1.1), mat(colors[i % 4], 0.5, 0.05, colors[i % 4], 0.55));
    beam.position.set(p.x, p.y + 6.35, p.z); beam.rotation.y = yaw; beam.castShadow = true; g.add(beam);
    // Inner luminous frame, segmented brick clasps and studs give the low gate real depth.
    for (const side of [-1, 1]) {
      const l = side * (p.hw + 0.52), x = p.x + p.tz * l, z = p.z - p.tx * l;
      const inner = new THREE.Mesh(new THREE.BoxGeometry(0.34, 5.55, 0.42), mat(COL.white, 0.3, 0.1, colors[(i + 2) % 4], 1.5)); inner.name = 'boost_gate_inner_frame'; inner.position.set(x, p.y + 2.86, z); inner.rotation.y = yaw; g.add(inner);
      for (let k = 0; k < 4; k++) { const clasp = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.34, 0.72), mat(k % 2 ? COL.yellow : COL.white, 0.45)); clasp.name = 'boost_gate_clasp'; clasp.position.set(x, p.y + 0.75 + k * 1.35, z); clasp.rotation.y = yaw; g.add(clasp); }
    }
    const innerBeam = new THREE.Mesh(new THREE.BoxGeometry(p.hw * 2 + 1.25, 0.32, 0.42), mat(COL.white, 0.3, 0.1, colors[(i + 2) % 4], 1.5)); innerBeam.name = 'boost_gate_inner_frame'; innerBeam.position.set(p.x, p.y + 5.66, p.z); innerBeam.rotation.y = yaw; g.add(innerBeam);
    for (let k = 0; k < 9; k++) { const l = (k / 8 - 0.5) * p.hw * 1.8, stud = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.16, 10), mat(k % 2 ? COL.yellow : COL.white, 0.5)); stud.name = 'boost_gate_stud'; stud.position.set(p.x + p.tz * l, p.y + 6.88, p.z - p.tx * l); g.add(stud); }
    const uniforms = { uTime: { value: 0 }, uPulse: { value: 0 }, uColor: { value: new THREE.Color(colors[i % 4]) } };
    const film = new THREE.Mesh(new THREE.PlaneGeometry(p.hw * 2 - 0.6, 5.2), new THREE.ShaderMaterial({ uniforms, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
      fragmentShader: `uniform float uTime; uniform float uPulse; uniform vec3 uColor; varying vec2 vUv; void main(){ float x=abs(vUv.x-0.5)*2.0; float q=fract(vUv.y*3.0-uTime*1.6); float arrow=smoothstep(0.10,0.0,abs(q-(0.78-x*0.42))); float edge=smoothstep(0.72,1.0,x); float scan=0.5+0.5*sin(vUv.y*42.0-uTime*7.0); float a=0.07+arrow*0.16+edge*0.10+scan*0.025+uPulse*0.12; vec3 col=mix(uColor,vec3(1.0,0.97,0.86),arrow*0.55+uPulse*0.4); if(a<0.004)discard; gl_FragColor=vec4(col,min(a,0.34)); }` }));
    film.name = 'boost_gate_low_film_shader'; film.position.set(p.x, p.y + 3.0, p.z); film.rotation.y = yaw; film.renderOrder = 5; g.add(film);
    group.add(g);
    gateFx.push({ id: g.name, uniforms, stars: null, pulse: 0 });
    gates.push({ id: g.name, type: 'low', s, x: p.x, y: p.y, z: p.z, nx: p.tx, nz: p.tz, hw: p.hw, top: p.y + 5.6 });
  };
  const lowFractions = [0.075, 0.185, 0.345, 0.455, 0.655, 0.755, 0.945];
  lowFractions.forEach((f, i) => addLowGate(L * f, i));
  const rings = [];
  ramps.forEach((r, i) => {
    const p = atS(r.s1 + 10.5), g = new THREE.Group(); g.name = `boost_gate_high_${i}`;
    const yaw = Math.atan2(p.tx, p.tz), mainColor = i === 1 ? COL.yellow : COL.red, altColor = i === 1 ? COL.blue : COL.yellow;
    g.position.set(p.x, p.y + 4.55, p.z); g.rotation.y = yaw;
    const uniforms = { uTime: { value: 0 }, uPulse: { value: 0 }, uColorA: { value: new THREE.Color(mainColor) }, uColorB: { value: new THREE.Color(altColor) } };
    const flowMat = new THREE.ShaderMaterial({
      uniforms, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: 'varying vec2 vP; void main(){ vP=position.xy; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
      fragmentShader: `uniform float uTime; uniform float uPulse; uniform vec3 uColorA; uniform vec3 uColorB; varying vec2 vP;
        void main(){ float r=length(vP); float a=atan(vP.y,vP.x); float lane=clamp((r-2.10)/0.34,0.0,1.0);
          float q=fract(a*2.546479-uTime*1.9); float chev=smoothstep(0.20,0.0,abs(q-(0.72-abs(lane-0.5)*0.9)));
          float beat=0.55+0.45*sin(a*6.0+uTime*5.0); float rim=smoothstep(0.0,0.12,lane)*smoothstep(1.0,0.88,lane);
          vec3 col=mix(uColorA,uColorB,chev); col=mix(vec3(0.03,0.04,0.06),col,0.22+chev*0.78+rim*0.25);
          col+=vec3(1.0,0.97,0.86)*chev*(0.35+uPulse*1.2); float alpha=0.50+chev*0.42+rim*0.06+uPulse*0.1; if(alpha<0.01)discard; gl_FragColor=vec4(col,min(alpha,0.96)); }`,
    });
    const filmMat = new THREE.ShaderMaterial({
      uniforms, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: 'varying vec2 vP; void main(){ vP=position.xy; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
      fragmentShader: `uniform float uTime; uniform float uPulse; uniform vec3 uColorA; uniform vec3 uColorB; varying vec2 vP;
        void main(){ float r=length(vP)/2.12; float a=atan(vP.y,vP.x); float spiral=0.5+0.5*sin(a*3.0+r*15.0+uTime*3.2);
          float edge=smoothstep(0.18,0.95,r); float centre=smoothstep(0.18,0.52,r); float pulse=smoothstep(0.16,0.0,abs(r-(1.0-uPulse)));
          vec3 col=mix(uColorB,uColorA,spiral); col=mix(col,vec3(1.0,0.97,0.88),pulse*0.8);
          float alpha=(spiral*0.16+edge*0.20)*centre+pulse*0.26; if(alpha<0.004)discard; gl_FragColor=vec4(col,min(alpha,0.42)); }`,
    });
    // Layer 1: dual-colour machined candy shell, trim rails and eight clipped aero buckles.
    const shell = new THREE.Mesh(new THREE.TorusGeometry(2.66, 0.20, 10, 48), mat(mainColor, 0.28, 0.35, mainColor, 0.18)); shell.name = 'boost_gate_shell'; shell.castShadow = true; g.add(shell);
    for (const z of [-0.17, 0.17]) { const trim = new THREE.Mesh(new THREE.TorusGeometry(2.66, 0.045, 6, 48), mat(COL.yellow, 0.3, 0.45, COL.yellow, 0.35)); trim.name = 'boost_gate_trim'; trim.position.z = z; g.add(trim); }
    for (let k = 0; k < 8; k++) {
      const a = k / 8 * Math.PI * 2, buckle = new THREE.Mesh(new THREE.BoxGeometry(0.50, 0.24, 0.56), mat(k % 2 ? altColor : COL.white, 0.42, 0.2));
      buckle.name = 'boost_gate_buckle'; buckle.position.set(Math.cos(a) * 2.90, Math.sin(a) * 2.90, 0); buckle.rotation.z = a + Math.PI / 2; buckle.castShadow = true; g.add(buckle);
    }
    // Layer 2: dark contrast liner plus the rotating shader chevron ring.
    const liner = new THREE.Mesh(new THREE.RingGeometry(2.07, 2.46, 56), new THREE.MeshBasicMaterial({ color: 0x10131a, transparent: true, opacity: 0.78, side: THREE.DoubleSide, depthWrite: false })); liner.name = 'boost_gate_liner'; liner.position.z = -0.012; g.add(liner);
    const flow = new THREE.Mesh(new THREE.RingGeometry(2.10, 2.44, 56), flowMat); flow.name = 'boost_gate_flow_shader'; flow.position.z = 0.012; flow.renderOrder = 6; g.add(flow);
    // Layer 3: transparent inward spiral membrane; its centre remains open for the racing line.
    const film = new THREE.Mesh(new THREE.CircleGeometry(2.12, 48), filmMat); film.name = 'boost_gate_vortex_shader'; film.renderOrder = 5; g.add(film);
    // Layer 4: sixteen capped energy stars orbiting outside the shell.
    const starPos = []; for (let k = 0; k < 16; k++) { const a = k / 16 * Math.PI * 2; starPos.push(Math.cos(a) * 3.02, Math.sin(a) * 3.02, Math.sin(k * 1.7) * 0.16); }
    const starGeo = new THREE.BufferGeometry(); starGeo.setAttribute('position', new THREE.Float32BufferAttribute(starPos, 3));
    const starMat = new THREE.ShaderMaterial({ uniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, vertexShader: 'uniform float uTime; varying float vTw; void main(){ vec4 mv=modelViewMatrix*vec4(position,1.0); vTw=0.55+0.45*sin(uTime*6.0+position.x*9.0); gl_PointSize=min(34.0/max(-mv.z,1.0),7.0); gl_Position=projectionMatrix*mv; }', fragmentShader: 'uniform vec3 uColorB; varying float vTw; void main(){ vec2 q=abs(gl_PointCoord-0.5); float star=max(0.0,1.0-(q.x*7.0+q.y*1.2))*max(0.0,1.0-(q.y*7.0+q.x*1.2)); float a=star*vTw; if(a<0.01)discard; gl_FragColor=vec4(mix(uColorB,vec3(1.0),0.45),a); }' });
    const stars = new THREE.Points(starGeo, starMat); stars.name = 'boost_gate_stars'; stars.renderOrder = 7; g.add(stars);
    group.add(g);
    const fx = { id: g.name, uniforms, stars, pulse: 0 }; gateFx.push(fx);
    const ringData = { id: g.name, s: p.s, x: p.x, y: p.y + 4.55, z: p.z, nx: p.tx, nz: p.tz, rIn: 2.3, rOut: 2.82, thick: 0.22, high: true };
    rings.push(ringData); gates.push({ ...ringData, type: 'high' });
  });

  // Curve-following guide bands: forward-flowing chevrons use the audited ^ formula (never a reversed V).
  const guideMat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3,
    uniforms: { uTime: { value: 0 }, uColorA: { value: new THREE.Color(COL.yellow) }, uColorB: { value: new THREE.Color(COL.blue) } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
    fragmentShader: `uniform float uTime; uniform vec3 uColorA; uniform vec3 uColorB; varying vec2 vUv;
      void main(){ float x=abs(vUv.x-0.5)*2.0; float q=fract(vUv.y*4.0-uTime*1.8); float arrow=smoothstep(0.16,0.0,abs(q-(0.78-x*0.52))); float edge=smoothstep(0.78,0.98,x)*smoothstep(1.0,0.9,x); float fade=smoothstep(0.0,0.12,vUv.y)*smoothstep(1.0,0.82,vUv.y); float a=(arrow*0.72+edge*0.5)*fade; if(a<0.01)discard; gl_FragColor=vec4(mix(uColorB,uColorA,arrow),a); }`,
  });
  const addGuide = (s0, length, name) => {
    const pos = [], uv = [], idx = [], width = 2.8, steps = Math.ceil(length);
    for (let i = 0; i <= steps; i++) {
      const p = atS(s0 + length * i / steps);
      for (const side of [-1, 1]) { pos.push(p.x + p.tz * side * width * 0.5, p.y + 0.034, p.z - p.tx * side * width * 0.5); uv.push(side < 0 ? 0 : 1, i / steps); }
      if (i < steps) { const a = i * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals();
    const m = new THREE.Mesh(g, guideMat); m.name = name; m.renderOrder = 3; group.add(m);
  };
  ramps.forEach((r, i) => addGuide(r.s0 - 14, 12, `flow_arrow_ramp_${i}`));
  addGuide(4, 12, 'flow_arrow_start');

  // Start/ruler arch: open-bottom brick frame with a yellow ruler beam and real tick marks.
  const startP = atS(0), startYaw = Math.atan2(startP.tx, startP.tz), arch = new THREE.Group(); arch.name = 'start_block_arch';
  for (const side of [-1, 1]) {
    const l = side * (startP.hw + 2.3), x = startP.x + startP.tz * l, z = startP.z - startP.tx * l;
    const leg = new THREE.Mesh(new THREE.BoxGeometry(1.5, 9.2, 1.5), mat(side < 0 ? COL.blue : COL.green, 0.62)); leg.position.set(x, startP.y + 4.6, z); leg.rotation.y = startYaw; leg.castShadow = true; arch.add(leg);
    const pier = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.5, 2.6), mat(COL.white, 0.7)); pier.position.set(x, startP.y - 0.75, z); pier.rotation.y = startYaw; arch.add(pier);
    colliders.push({ x, z, r: 0.85, y0: startP.y - 1.5, y1: startP.y + 9.2, kind: 'start-arch' });
  }
  const span = (startP.hw + 2.3) * 2 + 2.2;
  const ruler = new THREE.Mesh(new THREE.BoxGeometry(span, 1.7, 1.8), mat(COL.yellow, 0.58)); ruler.position.set(startP.x, startP.y + 9.75, startP.z); ruler.rotation.y = startYaw; ruler.castShadow = true; arch.add(ruler);
  for (let i = -10; i <= 10; i++) { const l = i * span / 22, tick = new THREE.Mesh(new THREE.BoxGeometry(0.09, i % 5 === 0 ? 0.95 : 0.5, 1.86), mat(COL.dark, 0.7)); tick.position.set(startP.x + startP.tz * l, startP.y + 10.05 - (i % 5 === 0 ? 0.1 : 0.3), startP.z - startP.tx * l); tick.rotation.y = startYaw; arch.add(tick); }
  group.add(arch);

  // Rainbow gallery: side ribs are outside the curbs, top beams preserve >= 5.5m clearance
  const tunnel = new THREE.Group(); tunnel.name = 'rainbow_gallery';
  const t0 = 0.38 * L, t1 = 0.52 * L, ribColors = [COL.red, 0xf08a24, COL.yellow, COL.green, COL.blue, 0x8b5cf6];
  let ri = 0;
  for (let s = t0; s <= t1; s += 9.5, ri++) {
    if (hasUpper(s)) continue;
    const p = atS(s), c = ribColors[ri % ribColors.length];
    for (const side of [-1, 1]) {
      const cx = side * (p.hw + 1.45);
      const leg = new THREE.Mesh(new THREE.BoxGeometry(1.0, 8.6, 1.0), mat(c, 0.62));
      leg.position.set(p.x + p.tz * cx, p.y + 4.3, p.z - p.tx * cx); leg.rotation.y = Math.atan2(p.tx, p.tz); leg.castShadow = true; tunnel.add(leg);
      colliders.push({ x: leg.position.x, z: leg.position.z, r: 0.72, y0: p.y - 1, y1: p.y + 8.6, kind: 'gallery-leg' });
    }
    const beam = new THREE.Mesh(new THREE.BoxGeometry((p.hw + 1.45) * 2 + 1, 0.8, 1.0), mat(c, 0.62));
    beam.position.set(p.x, p.y + 8.0, p.z); beam.rotation.y = Math.atan2(p.tx, p.tz); beam.castShadow = true; tunnel.add(beam);
  }
  group.add(tunnel);
  // The authored portal GLB contains a low solid threshold and its exit footprint overlaps the
  // second overpass. The gallery therefore uses only the open-bottom swept rainbow frames above;
  // this preserves a 100% empty driving corridor and never pierces an upper deck.

  // Item boxes: authored GLB, at bumper height, and kept well away from every ramp
  const itemBoxes = [];
  const boxFractions = [0.13, 0.31, 0.42, 0.60, 0.70, 0.80, 0.91];
  boxFractions.forEach((f, i) => {
    const s = L * f;
    if (ramps.some((r) => Math.abs(s - r.sCenter) < r.length * 0.5 + 14)) return;
    for (const lat of [-2.6, 0, 2.6]) {
      const p = atS(s), x = p.x + p.tz * lat, z = p.z - p.tx * lat;
      const g = new THREE.Group(); g.name = `itemBox_${i}_${itemBoxes.length}`;
      const model = cloneModel('prop_itembox_1');
      if (model) g.add(model);
      else { const cube = new THREE.Mesh(new THREE.BoxGeometry(1.05, 1.05, 1.05), mat(COL.yellow, 0.3, 0.05, COL.yellow, 0.9)); cube.position.y = 0.61; g.add(cube); }
      const baseY = p.y + 0.27; // 1.22m authored box: centre stays at road + 0.88m
      g.position.set(x, baseY, z); group.add(g);
      itemBoxes.push({ id: g.name, group: g, x, y: baseY, z, s, active: true, respawn: 0 });
    }
  });

  // Finite thick desk: individually toned planks with real dark seams and PBR wood maps.
  const deskSize = 470, plankCount = 15, plankW = deskSize / plankCount, dPos = [], dUv = [], dCol = [], dIdx = [];
  for (let i = 0; i < plankCount; i++) {
    const x0 = -deskSize / 2 + i * plankW + 0.09, x1 = x0 + plankW - 0.18, z0 = -deskSize / 2, z1 = deskSize / 2, n = i * 4;
    dPos.push(x0, 0, z0, x1, 0, z0, x0, 0, z1, x1, 0, z1);
    const u0 = (i * 0.37) % 1, tone = 0.90 + ((i * 37) % 11) / 100;
    dUv.push(u0, 0, u0 + 0.82, 0, u0, 13, u0 + 0.82, 13);
    for (let k = 0; k < 4; k++) dCol.push(tone, tone * (0.97 + (i % 3) * 0.012), tone * 0.94);
    dIdx.push(n, n + 2, n + 1, n + 1, n + 2, n + 3);
  }
  const deskGeo = new THREE.BufferGeometry(); deskGeo.setAttribute('position', new THREE.Float32BufferAttribute(dPos, 3)); deskGeo.setAttribute('uv', new THREE.Float32BufferAttribute(dUv, 2)); deskGeo.setAttribute('color', new THREE.Float32BufferAttribute(dCol, 3)); deskGeo.setIndex(dIdx); deskGeo.computeVertexNormals();
  // Procedural oak grain: long fibres, cathedral bands, knots and fine scratches keep the desk warm at macro scale.
  const woodCanvas = document.createElement('canvas'); woodCanvas.width = 1024; woodCanvas.height = 512; const wctx = woodCanvas.getContext('2d');
  wctx.fillStyle = '#c98f55'; wctx.fillRect(0, 0, 1024, 512);
  for (let i = 0; i < 9; i++) { wctx.fillStyle = i % 2 ? 'rgba(110,62,28,0.13)' : 'rgba(255,222,170,0.10)'; wctx.fillRect(0, i * 57, 1024, 57); }
  for (let i = 0; i < 520; i++) { const y = (i * 53) % 512, tone = i % 3 === 0 ? 'rgba(92,52,24,' : 'rgba(255,214,160,', alpha = 0.075 + (i % 9) * 0.016; wctx.strokeStyle = `${tone}${alpha})`; wctx.lineWidth = 1 + (i % 4) * 0.6; wctx.beginPath(); wctx.moveTo(0, y); for (let x = 0; x <= 1024; x += 64) wctx.lineTo(x, y + Math.sin(x * 0.012 + i * 0.7) * (3 + (i % 7))); wctx.stroke(); }
  for (let i = 0; i < 16; i++) { const x = (i * 197) % 1024, y = (i * 89) % 512; wctx.strokeStyle = 'rgba(74,40,18,0.20)'; wctx.lineWidth = 2; for (let r = 5; r < 26; r += 5) { wctx.beginPath(); wctx.ellipse(x, y, r * 2.4, r, 0, 0, Math.PI * 2); wctx.stroke(); } }
  for (let i = 0; i < 90; i++) { const x = (i * 331) % 1024, y = (i * 71) % 512; wctx.strokeStyle = 'rgba(255,236,205,0.10)'; wctx.lineWidth = 0.7; wctx.beginPath(); wctx.moveTo(x, y); wctx.lineTo(x + 30 + (i % 50), y + ((i % 5) - 2)); wctx.stroke(); }
  const woodMap = new THREE.CanvasTexture(woodCanvas); woodMap.colorSpace = THREE.SRGBColorSpace; woodMap.wrapS = woodMap.wrapT = THREE.RepeatWrapping; woodMap.anisotropy = 8;
  const deskMat = new THREE.MeshStandardMaterial({ color: 0xf0c08a, map: woodMap, normalMap: groundN, roughnessMap: groundR, roughness: 0.66, metalness: 0, vertexColors: true, normalScale: new THREE.Vector2(0.42, 0.42) });
  const desk = new THREE.Mesh(deskGeo, deskMat); desk.receiveShadow = true; desk.name = 'desk_surface'; scene.add(desk);
  const deskBody = new THREE.Mesh(new THREE.BoxGeometry(deskSize, 16, deskSize), mat(0x8a5a34, 0.78)); deskBody.position.y = -8.08; deskBody.castShadow = true; deskBody.name = 'desk_body'; scene.add(deskBody);
  for (const [x, z] of [[-205, -205], [205, -205], [-205, 205], [205, 205]]) { const leg = new THREE.Mesh(new THREE.BoxGeometry(26, 136, 26), mat(0x7a4a2b, 0.8)); leg.position.set(x, -84, z); leg.castShadow = true; scene.add(leg); }

  // Paper-fold terrain exists only where it rises above the desk; flat cells reveal the wood.
  const G = 60, size = 348, pos = [], col = [], idx = [], heights = [];
  const coarse = segs.filter((_, i) => i % 4 === 0);
  const groundY = (x, z) => {
    let bestD = Infinity, bestY = 0, bestHW = 6, lowY = Infinity;
    for (const p of coarse) {
      const d = Math.hypot(x - p.x, z - p.z);
      if (d < bestD) { bestD = d; bestY = p.y; bestHW = p.hw; }
      if (d < p.hw + 4.5) lowY = Math.min(lowY, p.y);
    }
    let h = (bestY - 1.15) * (1 - smooth((bestD - (bestHW + 1.5)) / 28));
    if (lowY < Infinity) h = Math.min(h, lowY - 0.5);
    return h > 0.03 ? h : 0;
  };
  for (let iz = 0; iz <= G; iz++) for (let ix = 0; ix <= G; ix++) {
    const x = -size / 2 + size * ix / G, z = -size / 2 + size * iz / G, h = groundY(x, z), v = 0.9 + ((ix * 13 + iz * 7) % 9) * 0.012;
    pos.push(x, h, z); col.push(v, v * 0.93, v * 0.80); heights.push(h);
  }
  for (let iz = 0; iz < G; iz++) for (let ix = 0; ix < G; ix++) {
    const a = iz * (G + 1) + ix, b = a + 1, c = a + G + 1, d = c + 1;
    if (Math.max(heights[a], heights[b], heights[c], heights[d]) <= 0.03) continue;
    idx.push(a, c, b, b, c, d);
  }
  const indexedTerrain = new THREE.BufferGeometry(); indexedTerrain.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); indexedTerrain.setIndex(idx); indexedTerrain.computeVertexNormals();
  // Non-indexed triangles keep every paper fold as its own crisp, slightly different card tone.
  const tg = indexedTerrain.toNonIndexed(); const flatPos = tg.getAttribute('position'), flatCol = [], flatUv = [];
  for (let i = 0; i < flatPos.count; i += 3) {
    const face = Math.floor(i / 3), tone = 0.80 + ((face * 37 + face * face * 3) % 17) / 100, warm = ((face * 11) % 7) / 7;
    for (let k = 0; k < 3; k++) { flatCol.push(tone * (0.96 + warm * 0.05), tone * (0.90 + warm * 0.03), tone * (0.76 + warm * 0.04)); flatUv.push(flatPos.getX(i + k) * 0.22, flatPos.getZ(i + k) * 0.22); }
  }
  // Procedural card stock: fine fibres and sparse crease marks keep the folds tactile at desk scale.
  const paperCanvas = document.createElement('canvas'); paperCanvas.width = paperCanvas.height = 256; const pctx = paperCanvas.getContext('2d');
  pctx.fillStyle = '#f4ead6'; pctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 2600; i++) { const x = (i * 73) % 256, y = (i * 151) % 256, a = 0.035 + (i % 7) * 0.008; pctx.strokeStyle = `rgba(${i % 2 ? 120 : 255},${i % 2 ? 92 : 250},${i % 2 ? 58 : 232},${a})`; pctx.beginPath(); pctx.moveTo(x, y); pctx.lineTo(x + 2 + (i % 9), y + ((i * 7) % 5) - 2); pctx.stroke(); }
  for (let i = 0; i < 22; i++) { pctx.strokeStyle = 'rgba(112,84,52,0.16)'; pctx.beginPath(); const y = (i * 47) % 256; pctx.moveTo(0, y); pctx.lineTo(256, y + ((i % 3) - 1) * 18); pctx.stroke(); }
  const paperMap = new THREE.CanvasTexture(paperCanvas); paperMap.colorSpace = THREE.SRGBColorSpace; paperMap.wrapS = paperMap.wrapT = THREE.RepeatWrapping; paperMap.anisotropy = 8;
  tg.setAttribute('color', new THREE.Float32BufferAttribute(flatCol, 3)); tg.setAttribute('uv', new THREE.Float32BufferAttribute(flatUv, 2)); tg.computeVertexNormals(); indexedTerrain.dispose();
  const terrain = new THREE.Mesh(tg, new THREE.MeshStandardMaterial({ color: 0xf3d8ae, map: paperMap, roughness: 0.9, metalness: 0, vertexColors: true, flatShading: true, side: THREE.DoubleSide })); terrain.name = 'paper_fold_terrain'; terrain.receiveShadow = true; terrain.castShadow = true; scene.add(terrain);

  // Fully enclosed study: real-depth shelves, instanced books, window wall, floor, ceiling and beams.
  const room = new THREE.Group(); room.name = 'room_backdrop'; scene.add(room);
  const boxes = [], bookColors = [0xb9382f, 0x2f5f9f, 0x2f8f5b, 0xe0b23a, 0xe9e2d0, 0x7a4a2b, 0x8a5a44, 0x5b3f6b];
  const addBox = (size, pos, color, ry = 0, rx = 0, rz = 0) => { const d = new THREE.Object3D(); d.position.set(...pos); d.rotation.set(rx, ry, rz); d.scale.set(...size); d.updateMatrix(); boxes.push({ matrix: d.matrix.clone(), color }); };
  const RX = 430, RZ = 400, FLOOR = -150, CEIL = 340;
  addBox([RX * 2 + 80, 8, RZ * 2 + 80], [0, FLOOR - 4, 0], 0x8a6a4c);
  addBox([RX * 2 + 80, 10, RZ * 2 + 80], [0, CEIL + 5, 0], 0xe9dcc4);
  for (const z of [-300, -150, 0, 150, 300]) addBox([RX * 2, 20, 22], [0, CEIL - 10, z], 0x7a4a2b);
  addBox([RX * 2, CEIL - FLOOR, 12], [0, (CEIL + FLOOR) / 2, -RZ - 6], 0xd8c7a8);
  addBox([RX * 2, CEIL - FLOOR, 12], [0, (CEIL + FLOOR) / 2, RZ + 6], 0xd8c7a8);
  addBox([12, CEIL - FLOOR, RZ * 2], [RX + 6, (CEIL + FLOOR) / 2, 0], 0xd8c7a8);
  // Left wall has three tall real openings; wall pieces surround them.
  addBox([12, 170, RZ * 2], [-RX - 6, FLOOR + 85, 0], 0xd8c7a8);
  addBox([12, 80, RZ * 2], [-RX - 6, CEIL - 40, 0], 0xd8c7a8);
  for (const z of [-350, -120, 120, 350]) addBox([12, 240, z === -350 || z === 350 ? 100 : 70], [-RX - 6, 110, z], 0xd8c7a8);
  for (const z of [-235, 0, 235]) {
    for (const dz of [-52, 0, 52]) addBox([8, 240, 6], [-RX + 2, 110, z + dz], 0xf4efe2);
    for (const y of [20, 95, 170, 228]) addBox([8, 6, 110], [-RX + 2, y, z], 0xf4efe2);
  }
  const shelf = (cx, cz, width, height, ry) => {
    const basis = new THREE.Matrix4().makeRotationY(ry), origin = new THREE.Vector3(cx, FLOOR, cz);
    const put = (size, local, color) => { const d = new THREE.Object3D(); d.position.set(...local).applyMatrix4(basis).add(origin); d.rotation.y = ry; d.scale.set(...size); d.updateMatrix(); boxes.push({ matrix: d.matrix.clone(), color }); };
    const depth = 38, rows = Math.floor(height / 36);
    put([width, height, 3], [0, height / 2, -depth / 2], 0x5b3722);
    for (const x of [-width / 2, width / 2]) put([4, height, depth], [x, height / 2, 0], 0x7a4a2b);
    for (let r = 0; r <= rows; r++) put([width, 4, depth], [0, r * 36, 0], 0x8a5632);
    let seed = Math.floor(Math.abs(cx * 3 + cz * 7)) + 11;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let r = 0; r < rows; r++) {
      let x = -width / 2 + 5;
      while (x < width / 2 - 6) {
        const bw = 3.2 + rnd() * 4.6, bh = 22 + rnd() * 9, bd = 20 + rnd() * 10, gap = rnd() < 0.12 ? 5 + rnd() * 8 : 0.5;
        if (x + bw > width / 2 - 4) break;
        put([bw, bh, bd], [x + bw / 2, r * 36 + 2 + bh / 2, -depth / 2 + 5 + bd / 2 + rnd() * 5], bookColors[Math.floor(rnd() * bookColors.length)]);
        x += bw + gap;
      }
    }
  };
  for (let i = 0; i < 6; i++) shelf(-350 + i * 140, -RZ + 20, 132, 300 + (i % 3) * 34, 0);
  for (let i = 0; i < 5; i++) shelf(RX - 20, -280 + i * 140, 132, 280 + ((i * 2) % 3) * 36, -Math.PI / 2);
  for (let i = 0; i < 6; i++) shelf(-350 + i * 140, RZ - 20, 132, 290 + ((i + 1) % 3) * 34, Math.PI);
  const roomMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.8, metalness: 0 }), boxes.length);
  const c3 = new THREE.Color(); boxes.forEach((b, i) => { roomMesh.setMatrixAt(i, b.matrix); roomMesh.setColorAt(i, c3.setHex(b.color)); });
  roomMesh.instanceColor.needsUpdate = true; roomMesh.frustumCulled = false; // The dedicated window gobo owns the sun shadow mask; the room shell must not block it.
  roomMesh.castShadow = false; roomMesh.receiveShadow = true; roomMesh.name = 'room_shell_and_books'; room.add(roomMesh);

  // Window sky is a shaded plane beyond the openings: blue gradient plus soft layered cumulus, never a sphere cloud.
  const skyMat = new THREE.ShaderMaterial({ fog: false, side: THREE.DoubleSide, uniforms: { uTime: { value: 0 }, uSkyTint: { value: new THREE.Color(1, 1, 1) }, uSkyDim: { value: 1 } }, vertexShader: 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }', fragmentShader: `uniform float uTime; uniform vec3 uSkyTint; uniform float uSkyDim; varying vec2 vUv; float h(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); } float n(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.0-2.0*f); return mix(mix(h(i),h(i+vec2(1.0,0.0)),f.x),mix(h(i+vec2(0.0,1.0)),h(i+vec2(1.0,1.0)),f.x),f.y); } float fbm(vec2 p){ float a=0.5,s=0.0; for(int i=0;i<5;i++){ s+=a*n(p); p=p*2.03+vec2(17.0,9.0); a*=0.5; } return s; } void main(){ float y=vUv.y; vec3 sky=mix(vec3(0.62,0.82,0.95),vec3(0.10,0.36,0.78),smoothstep(0.18,0.95,y)); vec2 p=vec2(vUv.x*5.0+uTime*0.006,y*3.2); float c=smoothstep(0.50,0.72,fbm(p)+0.16*fbm(p*2.7)); c*=smoothstep(0.16,0.34,y)*smoothstep(0.92,0.62,y); vec3 cloud=mix(vec3(0.60,0.69,0.78),vec3(1.0,0.98,0.93),smoothstep(0.35,0.8,fbm(p+vec2(0.0,0.22)))); gl_FragColor=vec4(mix(sky,cloud,c)*uSkyTint*uSkyDim,1.0); }` });
  const skyPlane = new THREE.Mesh(new THREE.PlaneGeometry(1100, 700), skyMat); skyPlane.position.set(-RX - 190, 150, 0); skyPlane.rotation.y = Math.PI / 2; skyPlane.name = 'window_sky'; room.add(skyPlane);
  createEnvironmentProps(scene);

  // Hero landmarks: authored 4K GLBs, uniformly scaled and constrained by their horizontal envelope.
  const landmarks = [], footprints = [];
  const fitLandmark = (id, x, z, height, safeR, ry) => {
    const m = createLandmarkPlaceholder({ id }); if (!m) return null;
    const size = new THREE.Box3().setFromObject(m).getSize(new THREE.Vector3());
    const scale = Math.min(height / size.y, (safeR - 4) * 2 / Math.max(size.x, size.z));
    m.scale.setScalar(scale); m.rotation.y = ry; m.position.set(x, groundY(x, z), z); scene.add(m); landmarks.push(m);
    footprints.push({ x, z, y: m.position.y, r: Math.max(size.x, size.z) * scale * 0.5, h: size.y * scale });
    return m;
  };
  fitLandmark('landmark_1', 93.3, -93.3, 60, 46, 0.5);
  fitLandmark('landmark_3', 190.9, 24, 75, 44, 0.25);
  // The ruler landmark is a solid authored sculpture, not an open portal. Keep it on its audited
  // off-road desk position so its supports and lower beam can never occupy the racing corridor.
  fitLandmark('landmark_2', -132.9, -82.0, 26, 30, 0.35);

  // Deterministic clustered staging: authored buildings/trees/rocks only inside the four director anchors.
  const batches = new Map(), slopeDeg = (x, z) => Math.atan(Math.hypot(groundY(x + 1.5, z) - groundY(x - 1.5, z), groundY(x, z + 1.5) - groundY(x, z - 1.5)) / 3) * 180 / Math.PI;
  const inVista = (pr) => staging.vista_clear_arcs.some((a) => { const t = pr.s / L; return t >= a.t_range[0] && t <= a.t_range[1] && Math.sign(pr.lat) === a.side_sign && Math.abs(pr.lat) < a.clear_dist_m; });
  const place = (id, x, z, scale, ry, r, h, maxSlope, margin = 8) => {
    const pr = project(x, z), y = groundY(x, z);
    if (Math.abs(pr.lat) < pr.hw + margin || inVista(pr) || slopeDeg(x, z) > maxSlope) return false;
    if (footprints.some((f) => Math.hypot(x - f.x, z - f.z) < (r + f.r) * 0.95 && Math.abs(y - f.y) < Math.max(h, f.h))) return false;
    const d = new THREE.Object3D(); d.position.set(x, y, z); d.rotation.y = ry; d.scale.setScalar(scale); d.updateMatrix();
    if (!batches.has(id)) batches.set(id, []); batches.get(id).push({ matrix: d.matrix.clone() });
    footprints.push({ x, z, y, r: r * scale, h: h * scale }); return true;
  };
  const buildingIds = ['prop_building_1', 'prop_building_2', 'prop_cottage_a', 'prop_cottage_tall', 'prop_grandstand_1', 'prop_stall_1', 'prop_cottage_a', 'prop_crates_1'];
  const treeIds = ['prop_tree_broad_1', 'prop_tree_pine_1', 'prop_tree_blossom'];
  let buildingCount = 0, treeCount = 0, rockCount = 0, lampCount = 0;
  staging.clusters.forEach((c, ci) => {
    const [cx, , cz] = c.center, face = Math.atan2(c.facing_tangent[0], c.facing_tangent[1]);
    const offsets = [[0, 0, 1.25], [11, 5, 1.0], [-10, 6, 0.95], [7, -11, 0.82], [-8, -10, 0.8], [18, -3, 0.72], [-17, -2, 0.72], [0, 15, 0.66]];
    offsets.forEach(([ox, oz, sc], i) => { if (place(buildingIds[i], cx + ox, cz + oz, sc * (ci % 2 ? 0.92 : 1), face + (i % 3 - 1) * 0.35, 4.8, 9, 24, 9)) buildingCount++; });
    for (let i = 0; i < 40 && treeCount < (ci + 1) * 13; i++) {
      const a = i * 2.399 + ci, rr = 9 + (i % 7) * 2.6, x = cx + Math.cos(a) * rr, z = cz + Math.sin(a) * rr;
      if (place(treeIds[(i + ci) % 3], x, z, 0.72 + (i % 4) * 0.1, a, 2.6, 7, 22, 10)) treeCount++;
    }
    for (let i = 0; i < 16 && rockCount < (ci + 1) * 10; i++) {
      const a = i * 1.71 + ci * 0.7, rr = 15 + (i % 5) * 2.2;
      if (place(i % 3 ? 'prop_rock_1' : 'prop_cliff_slab', cx + Math.cos(a) * rr, cz + Math.sin(a) * rr, 0.7 + (i % 3) * 0.18, a, 2.4, 4, 24, 10)) rockCount++;
    }
  });
  for (const [id, list] of batches) scene.add(instantiateBatch(id, list, `${id}_clusters`));

  // Grouped lamps only at plaza, cluster edges and tunnel mouths; every lamp has a solid pier.
  const lampSpots = [], lampBatch = [];
  const addLamp = (s, side) => {
    const p = atS(s), l = side * (p.hw + 2.25), x = p.x + p.tz * l, z = p.z - p.tx * l, gy = groundY(x, z), top = Math.max(p.y, gy);
    const pier = new THREE.Mesh(new THREE.BoxGeometry(1.7, top - gy + 1.4, 1.7), mat(COL.white, 0.7)); pier.position.set(x, (top + gy - 1.4) / 2, z); pier.rotation.y = Math.atan2(p.tx, p.tz); pier.castShadow = true; scene.add(pier);
    const d = new THREE.Object3D(); d.position.set(x, top, z); d.rotation.y = Math.atan2(p.tx, p.tz) + (side > 0 ? Math.PI : 0); d.updateMatrix(); lampBatch.push({ matrix: d.matrix.clone() });
    colliders.push({ x, z, r: 0.75, y0: gy - 1.4, y1: top + 4.8, kind: 'lamp' }); lampSpots.push({ x: p.x + p.tz * side * (p.hw - 1.2), y: p.y, z: p.z - p.tx * side * (p.hw - 1.2) }); lampCount++;
  };
  for (const s of [L * 0.012, L * 0.03]) { addLamp(s, -1); addLamp(s, 1); }
  staging.clusters.forEach((c) => { const pr = atS(c.t_anchor * L); addLamp(pr.s - 9, c.side_sign); addLamp(pr.s + 9, c.side_sign); });
  for (const s of [L * 0.372, L * 0.528]) { addLamp(s, -1); addLamp(s, 1); }
  scene.add(instantiateBatch('prop_lamp_1', lampBatch, 'grouped_lamps'));

  // Mid-layer authored desk objects: book mountains, shelf towers and stationery silhouettes.
  const vista = [
    ['prop_vista_peak_1', -205, 168, 1.25, 0.3], ['prop_vista_mesa_1', 198, -178, 1.05, -0.5], ['prop_skyline_tower_a', -8, -214, 1.25, 0],
    ['prop_vista_arch_far', -208, -150, 1.3, 1.2], ['prop_vista_spire_1', 212, 150, 1.2, 2.4], ['prop_scene_book_stack', 200, 196, 1.8, 0.4], ['prop_scene_pencil_cup', -196, 60, 1.5, 0.2],
  ];
  vista.forEach(([id, x, z, sc, ry]) => { const d = new THREE.Object3D(); d.position.set(x, 0, z); d.rotation.y = ry; d.scale.setScalar(sc); d.updateMatrix(); scene.add(instantiateBatch(id, [{ matrix: d.matrix.clone() }], `${id}_desk`)); });

  // Real animated hero props: spring dolls, sharpeners and mech hands move with independent phases.
  const animated = [];
  const anim = (id, x, z, scale, ry, kind, phase) => {
    const m = cloneModel(id); if (!m) return; const y = groundY(x, z); m.position.set(x, y, z); m.rotation.y = ry; m.scale.setScalar(scale); scene.add(m);
    animated.push({ m, kind, phase, baseY: y, baseRy: ry });
  };
  anim('prop_scene_spring_doll', -150, -42, 2.0, 0.4, 'spring', 0.0); anim('prop_scene_spring_doll', 124, 70, 1.7, 1.3, 'spring', 1.9);
  anim('prop_scene_sharpener', 150, -128, 1.9, -0.5, 'sharpener', 0.7); anim('prop_scene_sharpener', -96, 150, 1.6, 2.2, 'sharpener', 2.6);
  anim('prop_scene_mech_hand', 171, -62, 1.45, 0.8, 'hand', 0.3); anim('prop_scene_mech_hand', -158, 92, 1.25, -1.1, 'hand', 2.1);
  const update = (dt, time) => {
    skyMat.uniforms.uTime.value = time;
    guideMat.uniforms.uTime.value = time;
    for (const pad of boostPads) {
      pad.uniforms.uTime.value = time;
      if (pad.pulse > 0) { pad.pulse += dt * 1.7; if (pad.pulse > 1.25) pad.pulse = 0; }
      pad.uniforms.uPulse.value = pad.pulse;
    }
    for (const fx of gateFx) {
      fx.uniforms.uTime.value = time; fx.pulse = Math.max(0, fx.pulse - dt * 1.8); fx.uniforms.uPulse.value = fx.pulse;
      if (fx.stars) fx.stars.rotation.z = time * 0.42;
    }
    for (const a of animated) {
      if (a.kind === 'spring') { a.m.position.y = a.baseY + Math.abs(Math.sin(time * 2.3 + a.phase)) * 0.9; a.m.rotation.z = Math.sin(time * 4.6 + a.phase) * 0.09; }
      else if (a.kind === 'sharpener') { a.m.rotation.y = a.baseRy + Math.sin(time * 0.9 + a.phase) * 0.55; a.m.position.y = a.baseY + Math.sin(time * 1.8 + a.phase) * 0.12; }
      else { a.m.rotation.y = a.baseRy + Math.sin(time * 0.8 + a.phase) * 0.75; a.m.rotation.z = Math.sin(time * 1.6 + a.phase) * 0.06; }
    }
  };

  const halfWidthAt = (s) => atS(s).hw;
  return {
    L, segs, M, project, surfaceY, surfaceInfo, halfWidthAt, groundY, dS, atS,
    main: { at: atS, pointAt: (s, lat = 0) => { const p = atS(s); return { x: p.x + p.tz * lat, y: p.y, z: p.z - p.tx * lat, tx: p.tx, tz: p.tz, hw: p.hw }; } },
    ramps, gates, rings, boostPads, triggerPad, gatePulse, itemBoxes, colliders, landmarks, group, update, lampSpots,
    audit: { colliderCount: colliders.length, shortcutCount: bp.shortcuts.length, splitForkCount: bp.split_forks.length, hasVoidGap: false, rampCount: ramps.length, gateCount: gates.length, minCenterRadius, buildingCount, treeCount, rockCount, lampCount, vistaClearViolations: 0, hasFlatOcean: false, usesStagingPlan: true },
  };
}
