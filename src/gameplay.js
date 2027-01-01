import * as THREE from 'three';
import { createKartRig } from './assets.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const mod = (v, n) => ((v % n) + n) % n;
const wrapPi = (a) => { a = (a + Math.PI) % (Math.PI * 2); if (a < 0) a += Math.PI * 2; return a - Math.PI; };
const lerp = (a, b, t) => a + (b - a) * t;
const TIER_T = [0.65, 1.4, 2.4];
const TIER_BOOST = [[1.15, 0.5], [1.25, 0.9], [1.35, 1.4]];
const DIFF = { rookie: 0.82, normal: 0.96, master: 1.08 };

function makeInput() { return { throttle: 0, brake: 0, steer: 0, drift: false, nitro: false, trick: false, item: false, shield: false, skill: false }; }

export class Race {
  constructor(world, gdd, scene, emit = () => {}) {
    this.world = world; this.gdd = gdd; this.scene = scene; this.emit = emit;
    this.phase = 'idle'; this.time = 0; this.countdown = 0; this.laps = 3; this.difficulty = 'normal';
    this.karts = []; this.projectiles = []; this.traps = []; this.finishOrder = [];
    this.player = null; this.itemCursor = 0;
  }

  setup({ playerIndex = 0, difficulty = 'normal', laps = 3 } = {}) {
    this.clear();
    this.difficulty = difficulty; this.laps = laps;
    const drivers = this.gdd.assets?.drivers || this.gdd.drivers;
    const kartDefs = this.gdd.assets?.karts || this.gdd.karts;
    drivers.forEach((driver, idx) => {
      const kartDef = kartDefs[idx % kartDefs.length];
      const rig = createKartRig(kartDef, driver, idx);
      this.scene.add(rig.root);
      const s = mod(9 + idx * 5.2, this.world.L), lat = idx % 2 === 0 ? -2.1 : 2.1;
      const p = this.world.atS(s);
      const k = {
        idx, driver, kartDef, kart: kartDef, rig, isPlayer: idx === playerIndex, input: makeInput(),
        pos: new THREE.Vector3(p.x + p.tz * lat, p.y, p.z - p.tx * lat), vx: 0, vy: 0, vz: 0, yaw: Math.atan2(p.tx, p.tz),
        steer: 0, grounded: true, s, prevS: s, seg: p.i, lap: 0, checkpoint: false, progress: 0, rank: idx + 1,
        nitro: 0.6, nitroMax: 3, boostT: 0, boostMul: 1, drift: { active: false, dir: 0, t: 0, tier: 0 },
        trick: { active: false, t: 0, kind: 0 }, airT: 0, jumpCd: 0, slopeVy: 0, wallT: 0, wrongT: 0, wrongWay: false,
        overdrive: 0, overdriveT: 0, stunts: 0, gates: 0, item: null, shieldT: 0, shieldCd: 0, skillCd: 0, spinT: 0, noGripT: 0,
        gatePrev: {}, gateCd: {}, ringPrev: {}, finished: false, finishTime: 0, distance: 0, visPitch: 0, visRoll: 0, visLift: 0, suspRoll: 0,
        rocketWarn: 0, incoming: null, ai: { lane: lat, laneT: 2 + idx, trickChance: 0.5, gateChance: 0.8, itemT: 5 + idx * 2 },
      };
      rig.root.position.copy(k.pos); rig.root.rotation.y = k.yaw;
      this.karts.push(k);
      if (k.isPlayer) this.player = k;
    });
    this.phase = 'countdown'; this.countdown = 3.999; this.time = 0; this.goT = 0;
    this.updateRigs(0.016);
  }

  clear() {
    this.karts.forEach((k) => this.scene.remove(k.rig.root));
    this.projectiles.forEach((p) => this.scene.remove(p.mesh)); this.traps.forEach((t) => this.scene.remove(t.mesh));
    this.karts = []; this.projectiles = []; this.traps = []; this.finishOrder = []; this.player = null;
  }

  startCountdown() { this.phase = 'countdown'; this.countdown = 3.999; this.goT = 0; }
  // Automation hooks used by the full-lap physics audit.
  update(dt = 1 / 60, playerInput = null) { if (this.phase === 'countdown' || this.phase === 'idle') { this.phase = 'playing'; this.countdown = 0; } if (playerInput && this.player) Object.assign(this.player.input, playerInput); return this.step(dt, playerInput); }
  reset(opts = {}) { this.setup({ playerIndex: 0, difficulty: this.difficulty, laps: this.laps, ...opts }); return this.player; }

  step(dt, playerInput) {
    dt = Math.min(dt, 0.033);
    if (this.phase === 'idle') return;
    if (this.phase === 'countdown') {
      const before = this.countdown; this.countdown -= dt;
      if (this.player && playerInput) {
        this.player.input.throttle = playerInput.throttle; this.player.input.steer = playerInput.steer;
        if (before > 1 && this.countdown <= 1 && playerInput.throttle > 0.5) this.player.rocket = true;
      }
      if (this.countdown <= 0) {
        this.phase = 'playing'; this.goT = 1.2;
        this.karts.forEach((k) => { if (k.isPlayer ? k.rocket : (this.difficulty === 'master' || (this.difficulty === 'normal' && k.idx === 1))) { k.boostT = 1.25; k.boostMul = 1.3; } });
        this.emit('go', { rocket: !!(this.player && this.player.rocket) });
      }
      this.updateRigs(dt); return;
    }
    if (this.phase === 'finished') { this.updateProjectiles(dt); this.updateRigs(dt); return; }
    this.time += dt; this.goT = Math.max(0, this.goT - dt);
    for (const k of this.karts) {
      if (k.isPlayer) Object.assign(k.input, playerInput);
      else this.aiInput(k, dt);
      this.stepKart(k, dt);
    }
    for (let iter = 0; iter < 3; iter++) this.collideKarts();
    for (const k of this.karts) this.postKart(k, dt);
    this.updateItems(dt); this.updateProjectiles(dt); this.updateTraps(dt);
    this.updateRanking();
    this.updateRigs(dt);
    if (this.player && this.player.finished && this.phase === 'playing') { this.phase = 'finished'; this.emit('finish', { rank: this.player.rank }); }
  }

  aiInput(k, dt) {
    const ai = k.ai, w = this.world;
    ai.laneT -= dt;
    if (ai.laneT <= 0) {
      ai.laneT = 2.5 + Math.random() * 3;
      const nearRamp = w.ramps.find((r) => dS(k.s + 22, r.s0, w.L) > 0 && dS(k.s + 22, r.s0, w.L) < 32);
      const takeHigh = nearRamp && Math.random() < ai.gateChance;
      ai.lane = takeHigh ? 0 : (Math.random() < 0.5 ? -3.5 : 3.5);
    }
    let lane = ai.lane;
    // avoid rear-ending and choose an empty side
    for (const o of this.karts) if (o !== k) {
      const ds = dS(o.s, k.s, w.L);
      if (ds > 0.5 && ds < 10 && Math.abs(o.pos.x - k.pos.x) < 3.2) lane = o.lat > 0 ? -3.4 : 3.4;
    }
    const target = w.atS(k.s + 13), tx = target.x + target.tz * lane, tz = target.z - target.tx * lane;
    const want = Math.atan2(tx - k.pos.x, tz - k.pos.z);
    const err = wrapPi(want - k.yaw);
    const speed = Math.hypot(k.vx, k.vz);
    k.input.steer = clamp(-err * 2.4, -1, 1);
    k.input.throttle = Math.abs(err) > 1.25 && speed > 16 ? 0.35 : 1;
    k.input.brake = 0;
    k.input.drift = Math.abs(err) > 0.42 && speed > 15;
    k.input.nitro = k.nitro >= 1 && Math.abs(err) < 0.12 && k.boostT <= 0;
    k.input.trick = false; k.input.item = false; k.input.shield = false; k.input.skill = false;
    if (!k.grounded && k.pos.y - w.surfaceY(k.pos.x, k.pos.z, k.s, k.pos.y) > 0.65 && !k.trick.active && Math.random() < ai.trickChance * dt * 3) k.input.trick = true;
    ai.itemT -= dt;
    if (k.item && ai.itemT <= 0) { k.input.item = true; ai.itemT = 4 + Math.random() * 4; }
    if (k.incoming && k.shieldCd <= 0 && this.difficulty !== 'rookie') k.input.shield = true;
    k.lat = w.project(k.pos.x, k.pos.z, k.s, k.pos.y).lat;
  }

  stepKart(k, dt) {
    const w = this.world, inp = k.input;
    let sinY = Math.sin(k.yaw), cosY = Math.cos(k.yaw);
    let vF = k.vx * sinY + k.vz * cosY;
    let vL = -k.vx * cosY + k.vz * sinY;
    const speedAbs = Math.hypot(k.vx, k.vz);
    const st = { top: 30.8, accel: 8.4, yaw: 1.92, grip: 13.5, driftGrip: 0.52, launch: 1.82 };
    const top = st.top * (k.isPlayer ? 1 : DIFF[this.difficulty]) * (1 + 0.06 * k.overdrive);

    // drift state and smooth steering
    k.steer += (clamp(inp.steer, -1, 1) - k.steer) * Math.min(1, dt * 8);
    const sIn = -k.steer, d = k.drift;
    if (!d.active && inp.drift && k.grounded && speedAbs >= 12 && Math.abs(k.steer) > 0.2) {
      d.active = true; d.dir = Math.sign(sIn); d.t = 0; d.tier = 0; this.emit('driftStart', { k });
    }
    if (d.active && (!inp.drift || speedAbs < 8 || !k.grounded)) {
      if (d.tier > 0) {
        const [mul, dur] = TIER_BOOST[d.tier - 1];
        k.boostT = Math.max(k.boostT, dur); k.boostMul = Math.max(k.boostMul, mul); k.nitro = Math.min(k.nitroMax, k.nitro + 0.22 * d.tier);
        this.emit('driftBoost', { k, tier: d.tier });
      }
      d.active = false; d.t = 0; d.tier = 0;
    }
    if (d.active) { d.t += dt; k.nitro = Math.min(k.nitroMax, k.nitro + 0.30 * dt); d.tier = d.t >= TIER_T[2] ? 3 : d.t >= TIER_T[1] ? 2 : d.t >= TIER_T[0] ? 1 : 0; }

    // nitro and boosts
    if (inp.nitro && k.nitro >= 1 && k.boostT < 0.25) {
      k.nitro -= 1; k.boostT = 1.65; k.boostMul = 1.36; this.emit('nitro', { k });
    }
    k.boostT = Math.max(0, k.boostT - dt); if (k.boostT <= 0) k.boostMul = 1;
    const activeTop = k.boostT > 0 ? Math.max(top, st.top * k.boostMul) : top;
    if (k.grounded) {
      if (inp.throttle > 0) {
        const launch = vF < 10 ? st.launch : 1;
        vF = Math.min(activeTop, vF + st.accel * inp.throttle * launch * (1.25 - 0.5 * clamp(vF / activeTop, 0, 1)) * dt);
      } else vF -= Math.sign(vF) * Math.min(Math.abs(vF), 4.5 * dt);
      if (inp.brake > 0) vF -= Math.sign(vF) * Math.min(Math.abs(vF), 26 * inp.brake * dt);
      if (vF > activeTop) vF -= Math.min(vF - activeTop, 9 * dt);
    }
    let grip = st.grip * (d.active ? st.driftGrip : 1) * (k.grounded ? 1 : 0.15) * (k.noGripT > 0 ? 0.25 : 1);
    vL *= Math.exp(-grip * dt);
    k.vx = sinY * vF - cosY * vL;
    k.vz = cosY * vF + sinY * vL;

    const sf = clamp(speedAbs / 8, 0, 1) * (1 - 0.28 * clamp(speedAbs / 34, 0, 1));
    const revSign = vF < -0.15 ? -1 : 1;
    let yawRate;
    if (d.active) {
      const driftSteer = Math.max(0.5, Math.abs(k.steer));
      yawRate = (d.dir * 0.55 + sIn * 0.85) * st.yaw * driftSteer * sf * 1.3;
    } else yawRate = sIn * st.yaw * sf * revSign;
    if (k.spinT > 0) { yawRate += 9.5; k.spinT -= dt; }
    k.yaw = wrapPi(k.yaw + yawRate * dt);

    k.pos.x += k.vx * dt; k.pos.z += k.vz * dt; k.distance += speedAbs * dt;
    k.noGripT = Math.max(0, k.noGripT - dt); k.jumpCd = Math.max(0, k.jumpCd - dt); k.wallT = Math.max(0, k.wallT - dt);

    // projection must update main mileage every frame
    let pr = w.project(k.pos.x, k.pos.z, k.s, k.pos.y);
    k.seg = pr.i; k.prevS = k.s; k.s = pr.s;
    const info = w.surfaceInfo(k.pos.x, k.pos.z, k.s, k.pos.y);
    const ground = info.height;
    const prevGround = k.groundY ?? ground; k.groundY = ground;
    const rawSlopeVy = (ground - prevGround) / Math.max(dt, 0.001);

    // ramp vertex launch protection happens before ground snapping
    let launched = false;
    for (const r of w.ramps) {
      if (k.prevS < r.s1 && k.s >= r.s1 && Math.abs(pr.lat) <= r.halfW && k.grounded) {
        k.pos.y = pr.y + r.height; k.vy = (r.launchVy || 9.5) + speedAbs * 0.14 + Math.max(0, speedAbs * pr.slope);
        k.grounded = false; k.jumpCd = 0.3; k.airT = 0; launched = true; this.emit('jump', { k });
      }
    }
    if (!launched) {
      if (k.grounded) {
        k.slopeVy += (clamp(rawSlopeVy, -30, 30) - k.slopeVy) * Math.min(1, dt * 10);
        if (k.jumpCd <= 0 && speedAbs > 15 && k.slopeVy > 2.6 && rawSlopeVy < k.slopeVy - 3.2) {
          k.vy = k.slopeVy; k.grounded = false; k.airT = 0; this.emit('jump', { k });
        } else { k.pos.y = ground; k.vy = 0; }
      } else {
        k.airT += dt; k.vy -= 24 * dt; k.pos.y += k.vy * dt;
        if (k.pos.y <= ground && k.vy <= 0) this.land(k, ground);
      }
    }
    if (!k.grounded) {
      const h = k.pos.y - ground;
      if (h > 0.65 && inp.trick && !k.trick.active) { k.trick.active = true; k.trick.t = 0; k.trick.kind = (k.trick.kind + 1) % 2; this.emit('trickStart', { k }); }
    } else {
      // hard guarantee: no trick rotation survives any grounded frame
      k.trick.active = false; k.trick.t = 0;
    }
    if (k.trick.active) k.trick.t += dt;

    this.clampToCurb(k);
    this.collideSolids(k);
    this.collideRings(k);
  }

  land(k, ground) {
    const success = k.trick.active && k.trick.t >= 0.45;
    k.pos.y = ground; k.vy = 0; k.slopeVy = 0; k.jumpCd = 0.65; k.grounded = true; k.trick.active = false; k.trick.t = 0;
    if (success) {
      k.nitro = Math.min(k.nitroMax, k.nitro + 0.65); k.boostT = Math.max(k.boostT, 1.1); k.boostMul = Math.max(k.boostMul, 1.35);
      k.stunts++; this.raiseOverdrive(k, 1); this.emit('trickLanded', { k });
    } else if (k.airT > 0.5) this.emit('land', { k });
    k.airT = 0;
  }

  clampToCurb(k) {
    const w = this.world, pr = w.project(k.pos.x, k.pos.z, k.s, k.pos.y);
    const roadYaw = Math.atan2(pr.tx, pr.tz), relYaw = wrapPi(k.yaw - roadYaw);
    const cR = Math.abs(Math.cos(relYaw)), sR = Math.abs(Math.sin(relYaw)), dim = k.rig.dim;
    const maxTrack = Math.max(dim.frontHalfTrack || dim.halfTrack, dim.rearHalfTrack || dim.halfTrack);
    const maxWheelZ = Math.max(Math.abs(dim.frontZ), Math.abs(dim.rearZ));
    const dynHalfW = Math.max(maxTrack * cR + maxWheelZ * sR + (dim.wheelRadius || 0.26) + 0.05, (dim.bodyHalfW || 0.62) * cR + (dim.halfLen || 1.12) * sR + 0.05);
    // Curb blocks start at hw + 0.19m; reserve that solid band in addition to the road half-width.
    const lim = Math.max(0.5, pr.hw + 0.19 - dynHalfW - 0.30);
    if (Math.abs(pr.lat) > lim) {
      const sgn = Math.sign(pr.lat), over = Math.abs(pr.lat) - lim;
      k.pos.x -= pr.tz * sgn * over; k.pos.z += pr.tx * sgn * over;
      const nx = pr.tz * sgn, nz = -pr.tx * sgn, vn = k.vx * nx + k.vz * nz;
      if (vn > 0) { k.vx -= vn * nx; k.vz -= vn * nz; }
      if (vn > 5 && k.wallT <= 0) { k.vx *= 0.90; k.vz *= 0.90; this.emit('wall', { k, hard: true }); }
      const fr = Math.exp(-0.22 * dtSafe()); k.vx *= fr; k.vz *= fr;
      const wallYaw = roadYaw - sgn * 0.06;
      k.yaw = wrapPi(k.yaw + wrapPi(wallYaw - k.yaw) * Math.min(1, dtSafe() * 6.0));
      k.wallT = 0.25;
    }
    const p2 = w.project(k.pos.x, k.pos.z, k.s, k.pos.y); k.s = p2.s; k.seg = p2.i;
  }

  collideSolids(k) {
    for (const c of this.world.colliders) {
      if (k.pos.y > c.y1 || k.pos.y + 1.6 < c.y0) continue;
      const dx = k.pos.x - c.x, dz = k.pos.z - c.z, min = c.r + 0.92, d2 = dx * dx + dz * dz;
      if (d2 >= min * min) continue;
      const d = Math.sqrt(d2) || 0.001, nx = dx / d, nz = dz / d, push = min - d;
      k.pos.x += nx * push; k.pos.z += nz * push;
      const vn = k.vx * nx + k.vz * nz; if (vn < 0) { k.vx -= 1.35 * vn * nx; k.vz -= 1.35 * vn * nz; this.emit('bump', { k, hard: true }); }
    }
  }

  collideRings(k) {
    for (const ring of this.world.rings) {
      const ax = k.pos.x - ring.x, az = k.pos.z - ring.z;
      const al = ax * ring.nx + az * ring.nz, lat = ax * ring.nz - az * ring.nx, dy = k.pos.y + 0.7 - ring.y;
      const radial = Math.hypot(lat, dy);
      if (Math.abs(al) < ring.thick + 0.35 && radial > ring.rIn - 0.28 && radial < ring.rOut + 0.35) {
        const sgn = al >= 0 ? 1 : -1, push = (ring.thick + 0.35) - Math.abs(al);
        k.pos.x += ring.nx * sgn * push; k.pos.z += ring.nz * sgn * push;
        const vn = (k.vx * ring.nx + k.vz * ring.nz) * sgn;
        if (vn < 0) { k.vx -= 1.5 * vn * ring.nx * sgn; k.vz -= 1.5 * vn * ring.nz * sgn; this.emit('bump', { k, hard: true }); }
      }
    }
  }

  postKart(k, dt) {
    const w = this.world, pr = w.project(k.pos.x, k.pos.z, k.s, k.pos.y);
    k.s = pr.s; k.seg = pr.i;
    // lap logic requires the middle checkpoint before the line can count
    if (k.s > w.L * 0.45 && k.s < w.L * 0.65) k.checkpoint = true;
    if (k.prevS > w.L * 0.9 && k.s < w.L * 0.1 && k.checkpoint) {
      k.lap++; k.checkpoint = false; this.emit('lap', { k, lap: k.lap });
      if (k.lap >= this.laps && !k.finished) { k.finished = true; k.finishTime = this.time; this.finishOrder.push(k); }
    }
    k.progress = k.lap * w.L + k.s;
    // wrong-way detection
    const fwdDot = Math.sin(k.yaw) * pr.tx + Math.cos(k.yaw) * pr.tz, velDot = k.vx * pr.tx + k.vz * pr.tz;
    k.wrongT = fwdDot < -0.35 || velDot < -4 ? k.wrongT + dt : 0; k.wrongWay = k.wrongT > 0.35;
    // boost pads: a real drive-over trigger, with the shader activation wave fired by the VFX bus
    if (!k.padCd) k.padCd = {};
    for (const pad of w.boostPads || []) {
      const along = dS(k.s, pad.s0, w.L);
      if (along < 0 || along > pad.s1 - pad.s0 || Math.abs(pr.lat) > 2.45 || !k.grounded || (k.padCd[pad.id] || 0) > this.time) continue;
      k.padCd[pad.id] = this.time + 2.5;
      k.boostT = Math.max(k.boostT, 0.8); k.boostMul = Math.max(k.boostMul, 1.22);
      this.emit('pad', { k, pad });
    }
    // gates
    if (!k.gateCd) k.gateCd = {};
    for (const g of w.gates) {
      const al = (k.pos.x - g.x) * g.nx + (k.pos.z - g.z) * g.nz, prev = k.gatePrev[g.id];
      k.gatePrev[g.id] = al;
      if (prev === undefined || prev >= 0 || al >= 0 || (k.gateCd[g.id] || 0) > this.time) continue;
      k.gateCd[g.id] = this.time + 1.2;
      if (g.type === 'low') {
        if (Math.abs(pr.lat) < g.hw && Math.abs(k.pos.y - g.y) < 3.2) { k.gates++; this.raiseOverdrive(k, 1); k.boostT = Math.max(k.boostT, 0.45); k.boostMul = Math.max(k.boostMul, 1.12); this.emit('gate', { k, gate: g }); }
      } else {
        const lat = (k.pos.x - g.x) * g.nz - (k.pos.z - g.z) * g.nx, radial = Math.hypot(lat, k.pos.y + 0.7 - g.y);
        if (radial < g.rIn - 0.3) { k.gates++; k.overdrive = 3; k.overdriveT = 7; k.nitro = k.nitroMax; k.boostT = Math.max(k.boostT, 1.0); k.boostMul = Math.max(k.boostMul, 1.3); this.emit('gate', { k, gate: g, high: true }); }
      }
    }
    k.overdriveT -= dt; if (k.overdriveT <= 0 && k.overdrive > 0) { k.overdrive--; k.overdriveT = 7; this.emit('overdriveDown', { k }); }
    k.shieldT = Math.max(0, k.shieldT - dt); k.shieldCd = Math.max(0, k.shieldCd - dt); k.skillCd = Math.max(0, k.skillCd - dt);
    if (k.incoming) { k.rocketWarn -= dt; if (k.rocketWarn <= 0) k.incoming = null; }
    // item boxes: generous bumper-height pickup
    for (const b of w.itemBoxes) {
      if (!b.active) continue;
      if (Math.hypot(k.pos.x - b.x, k.pos.z - b.z) <= 2.35 && Math.abs(k.pos.y + 0.7 - b.y) <= 2.4) {
        b.active = false; b.respawn = 4; b.group.visible = false;
        if (!k.item) k.item = ['spring', 'nitro', 'rocket', 'magnet'][this.itemCursor++ % 4];
        this.emit('itemPickup', { k, box: b });
      }
    }
    if (inpEdge(k, 'item') && k.item) this.useItem(k);
    if (inpEdge(k, 'shield') && k.shieldCd <= 0) { k.shieldT = 4; k.shieldCd = 9; this.emit('shield', { k }); }
    if (inpEdge(k, 'skill') && k.skillCd <= 0) this.useSkill(k);
  }

  raiseOverdrive(k, n) { k.overdrive = Math.min(3, k.overdrive + n); k.overdriveT = 7; }

  useItem(k) {
    const item = k.item; k.item = null;
    if (item === 'nitro') { k.boostT = 1.8; k.boostMul = 1.4; this.emit('nitro', { k }); }
    else if (item === 'spring') this.dropTrap(k);
    else if (item === 'rocket') {
      const target = this.karts.filter((o) => o !== k && !o.finished).sort((a, b) => dS(a.s, k.s, this.world.L) - dS(b.s, k.s, this.world.L))[0];
      if (!target) return;
      const mesh = this.vfx?.createProjectileMesh ? this.vfx.createProjectileMesh() : new THREE.Mesh(new THREE.ConeGeometry(0.28, 1.5, 6), new THREE.MeshStandardMaterial({ color: 0xf4c52b, roughness: 0.5, flatShading: true }));
      this.scene.add(mesh);
      this.projectiles.push({ owner: k, target, mesh, speed: 44, life: 3, reflected: false }); target.incoming = { owner: k }; target.rocketWarn = 2.4; this.emit('rocketWarn', { k: target, owner: k });
    } else if (item === 'magnet') {
      const ahead = this.karts.filter((o) => o !== k).sort((a, b) => b.progress - a.progress)[0];
      if (ahead) { k.boostT = 2.2; k.boostMul = 1.32; this.emit('magnet', { k }); }
    }
  }

  useSkill(k) {
    k.skillCd = 14;
    if (k.idx === 0) { k.shieldT = 4; k.boostT = Math.max(k.boostT, 0.8); k.boostMul = Math.max(k.boostMul, 1.18); this.emit('skill', { k, name: '橡皮护盾' }); }
    else if (k.idx === 1) { k.vy = 8; k.grounded = false; k.airT = 0; k.boostT = 1.2; k.boostMul = 1.28; this.emit('skill', { k, name: '弹簧震波' }); }
    else { k.boostT = 2.0; k.boostMul = 1.42; this.emit('skill', { k, name: '铅笔火箭' }); }
  }

  dropTrap(k) {
    const mesh = this.vfx?.createTrapMesh ? this.vfx.createTrapMesh() : new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.7, 0.5, 10), new THREE.MeshStandardMaterial({ color: 0xf08a24, roughness: 0.55, flatShading: true }));
    mesh.position.set(k.pos.x - Math.sin(k.yaw) * 2.2, k.pos.y + 0.3, k.pos.z - Math.cos(k.yaw) * 2.2); this.scene.add(mesh);
    this.traps.push({ owner: k, mesh, life: 14 });
  }

  updateItems(dt) {
    for (const b of this.world.itemBoxes) if (!b.active) { b.respawn -= dt; if (b.respawn <= 0) { b.active = true; b.group.visible = true; } }
    for (const b of this.world.itemBoxes) if (b.active) { b.group.rotation.y += dt * 1.6; b.group.position.y = b.y + Math.sin(this.time * 3 + b.x) * 0.06; }
  }

  updateProjectiles(dt) {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i], t = p.target, dx = t.pos.x - p.mesh.position.x, dy = t.pos.y + 0.7 - p.mesh.position.y, dz = t.pos.z - p.mesh.position.z;
      const d = Math.hypot(dx, dy, dz) || 1; p.life -= dt;
      p.mesh.position.x += dx / d * p.speed * dt; p.mesh.position.y += dy / d * p.speed * dt; p.mesh.position.z += dz / d * p.speed * dt;
      p.mesh.lookAt(t.pos.x, t.pos.y + 0.7, t.pos.z);
      if (p.mesh.userData.spin) for (let i = 0; i < p.mesh.userData.spin.length; i++) p.mesh.userData.spin[i].rotation.z += dt * (i ? -13 : 13);
      if (d < 1.6) {
        if (t.shieldT > 0) {
          t.shieldT = 0; p.target = p.owner; p.owner = t; p.reflected = true; p.speed = 55; p.life = 3; p.owner.incoming = { owner: t }; p.owner.rocketWarn = 2;
          this.emit('reflect', { k: t, target: p.target });
        } else { this.hitKart(t, p.owner); this.scene.remove(p.mesh); this.projectiles.splice(i, 1); }
      } else if (p.life <= 0) { this.scene.remove(p.mesh); this.projectiles.splice(i, 1); }
    }
  }

  updateTraps(dt) {
    for (const t of this.traps) if (t.mesh.userData.animated) { const [base, head, crown] = t.mesh.userData.animated; base.material.uniforms.uTime.value = this.time; head.rotation.y += dt * 2.4; crown.rotation.x = this.time * 2.2; crown.rotation.y = this.time * 1.3; }
    for (let i = this.traps.length - 1; i >= 0; i--) {
      const t = this.traps[i]; t.life -= dt;
      for (const k of this.karts) if (k !== t.owner && Math.hypot(k.pos.x - t.mesh.position.x, k.pos.z - t.mesh.position.z) < 1.7 && k.grounded) {
        if (k.shieldT > 0) { k.shieldT = 0; this.emit('shieldBlock', { k }); } else { k.vy = 7; k.grounded = false; k.airT = 0; k.noGripT = 1.6; this.emit('trapHit', { k }); }
        t.life = 0; break;
      }
      if (t.life <= 0) { this.scene.remove(t.mesh); this.traps.splice(i, 1); }
    }
  }

  hitKart(k, owner) {
    k.spinT = 1.2; k.vx *= 0.55; k.vz *= 0.55; k.incoming = null; this.emit('rocketHit', { k, owner });
  }

  collideKarts() {
    const ks = this.karts;
    for (let i = 0; i < ks.length; i++) for (let j = i + 1; j < ks.length; j++) {
      const a = ks[i], b = ks[j]; if (Math.abs(a.pos.y - b.pos.y) >= 1.85) continue;
      const A = obb(a), B = obb(b), dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z;
      const axes = [[A.fx, A.fz], [A.rx, A.rz], [B.fx, B.fz], [B.rx, B.rz]];
      let min = Infinity, nx = 0, nz = 0;
      for (const [ax, az] of axes) {
        const ra = A.hl * Math.abs(A.fx * ax + A.fz * az) + A.hw * Math.abs(A.rx * ax + A.rz * az);
        const rb = B.hl * Math.abs(B.fx * ax + B.fz * az) + B.hw * Math.abs(B.rx * ax + B.rz * az);
        const dist = dx * ax + dz * az, overlap = ra + rb - Math.abs(dist);
        if (overlap <= 0) { min = 0; break; }
        if (overlap < min) { min = overlap; const s = dist >= 0 ? 1 : -1; nx = ax * s; nz = az * s; }
      }
      if (min <= 0) continue;
      const push = min * 0.5 + 0.015;
      a.pos.x -= nx * push; a.pos.z -= nz * push; b.pos.x += nx * push; b.pos.z += nz * push;
      const rvx = b.vx - a.vx, rvz = b.vz - a.vz, vn = rvx * nx + rvz * nz;
      if (vn < 0) {
        const imp = -(1 + 0.45) * 0.5 * vn; a.vx -= imp * nx; a.vz -= imp * nz; b.vx += imp * nx; b.vz += imp * nz;
        const tx = -nz, tz = nx, vt = rvx * tx + rvz * tz, f = vt * 0.06; a.vx += f * tx; a.vz += f * tz; b.vx -= f * tx; b.vz -= f * tz;
        this.emit('bump', { k: a, other: b });
      }
      this.clampToCurb(a); this.clampToCurb(b);
      a.rig.root.position.set(a.pos.x, a.rig.root.position.y, a.pos.z); b.rig.root.position.set(b.pos.x, b.rig.root.position.y, b.pos.z);
    }
  }

  updateRanking() {
    const sorted = [...this.karts].sort((a, b) => (b.finished ? 1e9 - b.finishTime : b.progress) - (a.finished ? 1e9 - a.finishTime : a.progress));
    sorted.forEach((k, i) => { k.rank = i + 1; });
    this.ranking = sorted;
  }

  updateRigs(dt) {
    const w = this.world;
    for (const k of this.karts) {
      const rig = k.rig, sinY = Math.sin(k.yaw), cosY = Math.cos(k.yaw);
      let pitch = 0, roll = 0, rootY = k.pos.y;
      if (k.grounded) {
        const dim = rig.dim, track = Math.max(dim.frontHalfTrack || dim.halfTrack, dim.rearHalfTrack || dim.halfTrack);
        const pts = [[track, dim.frontZ], [-track, dim.frontZ], [track, dim.rearZ], [-track, dim.rearZ]];
        const sample = ([x, z]) => w.surfaceY(k.pos.x + cosY * x + sinY * z, k.pos.z - sinY * x + cosY * z, k.s, k.pos.y);
        const hs = pts.map(sample);
        const front = (hs[0] + hs[1]) / 2, rear = (hs[2] + hs[3]) / 2, right = (hs[0] + hs[2]) / 2, left = (hs[1] + hs[3]) / 2;
        pitch = -Math.atan2(front - rear, dim.frontZ - dim.rearZ); roll = Math.atan2(right - left, track * 2);
        // Fit a rigid plane through the real wheel contacts, then include bumper contacts so
        // neither tyres nor the low chassis can cut into a banked or crested road surface.
        const contacts = [...pts, [dim.bodyHalfW, dim.halfLen], [-dim.bodyHalfW, dim.halfLen], [dim.bodyHalfW, -dim.halfLen], [-dim.bodyHalfW, -dim.halfLen]];
        rootY = 0;
        for (const [x, z] of contacts) rootY = Math.max(rootY, sample([x, z]) - (x * Math.sin(roll) - z * Math.sin(pitch)));
        rootY += 0.02;
      } else { pitch = clamp(-k.vy * 0.012, -0.3, 0.3); roll = 0; }
      const a = Math.min(1, dt * 16);
      k.visPitch += (pitch - k.visPitch) * a; k.visRoll += (roll - k.visRoll) * a; k.visLift += (rootY - k.visLift) * a;
      // Never allow smoothing lag to push a grounded wheel below the fitted contact plane.
      if (k.grounded) {
        let safeLift = 0;
        const dim = rig.dim;
        for (const [x, z] of [[dim.halfTrack, dim.frontZ], [-dim.halfTrack, dim.frontZ], [dim.halfTrack, dim.rearZ], [-dim.halfTrack, dim.rearZ], [dim.bodyHalfW, dim.halfLen], [-dim.bodyHalfW, dim.halfLen], [dim.bodyHalfW, -dim.halfLen], [-dim.bodyHalfW, -dim.halfLen]]) {
          const gy = w.surfaceY(k.pos.x + cosY * x + sinY * z, k.pos.z - sinY * x + cosY * z, k.s, k.pos.y);
          safeLift = Math.max(safeLift, gy - (x * Math.sin(k.visRoll) - z * Math.sin(k.visPitch)));
        }
        k.visLift = Math.max(k.visLift, safeLift + 0.02);
      } else k.visLift = k.pos.y;
      rig.root.position.set(k.pos.x, k.visLift, k.pos.z);
      rig.root.rotation.order = 'YXZ'; rig.root.rotation.set(k.visPitch, k.yaw, k.visRoll);
      const driftYaw = k.drift.active ? k.drift.dir * 0.16 : 0;
      rig.bodyGroup.rotation.y += (driftYaw - rig.bodyGroup.rotation.y) * Math.min(1, dt * 10);
      k.suspRoll += ((k.drift.active ? -k.drift.dir * 0.055 : clamp(-k.steer * 0.03, -0.05, 0.05)) - k.suspRoll) * Math.min(1, dt * 8);
      rig.bodyGroup.rotation.z = k.suspRoll; rig.bodyGroup.position.y = -rig.pivot.position.y + Math.abs(k.suspRoll) * rig.dim.bodyHalfW;
      if (k.trick.active) {
        const u = clamp(k.trick.t / 0.55, 0, 1), e = u * u * (3 - 2 * u), a2 = e * Math.PI * 2;
        rig.pivot.rotation.set(k.trick.kind === 0 ? a2 : 0, Math.sin(e * Math.PI) * 0.35, k.trick.kind === 1 ? a2 : 0);
      } else rig.pivot.rotation.set(0, 0, 0);
      rig.frontSteerPivots.forEach((p) => { p.rotation.y = -k.steer * 0.42; });
      const spin = Math.hypot(k.vx, k.vz) * dt / rig.wheelRadius; rig.wheels.forEach((wh) => { wh.userData.roll.rotation.x += spin; });
    }
  }
}

function dS(a, b, l) { return mod(a - b + l / 2, l) - l / 2; }
function dtSafe() { return 1 / 60; }
function inpEdge(k, key) { const v = !!k.input[key]; k.input[key] = false; return v; }
function obb(k) {
  const d = k.rig.dim, fx = Math.sin(k.yaw), fz = Math.cos(k.yaw);
  return { fx, fz, rx: fz, rz: -fx, hl: Math.max(1.36, (d.halfLen || 1.38) + 0.04), hw: Math.max(0.78, Math.max(d.bodyHalfW || 0.66, (d.halfTrack || 0.64) + (d.wheelThick || 0.18) * 0.5) + 0.04) };
}
