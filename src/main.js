import * as THREE from 'three';
import { buildWorld } from './track.js';
import { Race } from './gameplay.js';
import { UI, fmt } from './ui.js';
import { createKartRig, loadAssets, assetDebug } from './assets.js';
import { createAtmosphere } from './atmosphere.js';
import { createVfx } from './vfx.js';
import { createAudio } from './audio.js';

const canvas = document.querySelector('#game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.02; renderer.outputColorSpace = THREE.SRGBColorSpace;
const scene = new THREE.Scene(); scene.background = new THREE.Color(0xd9cdb8);
const camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.5, 1400);

const gdd = await fetch('./gdd.json').then((r) => r.json());
const audio = createAudio(gdd);
// All runtime GLBs and the complete showcase LOD load in parallel before world construction.
await loadAssets((p) => { const bar = document.querySelector('#loading progress'); if (bar) bar.value = p; });
const world = await buildWorld(scene);
const atmosphere = await createAtmosphere(scene, renderer, camera, world);
const vfx = createVfx(scene, camera, world);
const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || false;
vfx.setReducedMotion(reducedMotion); atmosphere.setReducedMotion(reducedMotion);
let race = null, ui = null, garage = null, paused = false;
const camLook = new THREE.Vector3(), camDesired = new THREE.Vector3();
const keys = new Set(); let input = { throttle: 0, brake: 0, steer: 0, drift: false, nitro: false, trick: false, item: false, shield: false, skill: false };
let lastLapStart = 0, countdownShown = null;
let drag = false, yaw = 0.72, pitch = 0.2, cruise = false;
const resetGarageCamera = () => { yaw = 0.72; pitch = 0.2; camera.clearViewOffset(); snapGarageCamera(); };

function snapGarageCamera() {
  const g = garage.root.position, a = garage.root.rotation.y + 0.58 + (yaw - 0.72), r = 5.8;
  camera.position.set(g.x + Math.sin(a) * r, g.y + 1.55 + pitch * 3.2, g.z + Math.cos(a) * r);
  camLook.set(g.x, g.y + 0.8, g.z); camera.lookAt(camLook);
  // Shift the hero car in screen space so the bottom selection cards never cover a wheel.
  const w = window.innerWidth, h = window.innerHeight;
  camera.setViewOffset(w, h, -Math.round(w * 0.085), 0, w, h);
}

function setGarage(idx) {
  if (garage) scene.remove(garage.root);
  const drivers = gdd.assets?.drivers || gdd.drivers, karts = gdd.assets?.karts || gdd.karts;
  garage = createKartRig(karts[idx], drivers[idx], idx); garage.root.name = 'garageHolder'; garage.setLod('showcase');
  const p = world.atS(24); garage.root.position.set(p.x, p.y, p.z); garage.root.rotation.y = Math.atan2(p.tx, p.tz); scene.add(garage.root);
  garage.root.updateMatrixWorld(true); snapGarageCamera();
}
setGarage(0);

function startRace(idx, difficulty) {
  if (garage) garage.root.visible = false;
  if (race) for (const k of race.karts) vfx.detachKart(k);
  vfx.clear();
  race.setup({ playerIndex: idx, difficulty, laps: gdd.tracks[0].laps });
  // Race start swaps the showcase body and all four showcase wheels back to lightweight runtime LOD.
  race.karts.forEach((k) => k.rig.setLod('runtime'));
  race.player.idx = idx; race.player.isPlayer = true; race.karts.forEach((k) => { k.isPlayer = k.idx === idx; });
  race.player = race.karts[idx];
  input = { throttle: 0, brake: 0, steer: 0, drift: false, nitro: false, trick: false, item: false, shield: false, skill: false };
  camera.clearViewOffset();
  lastLapStart = 0; countdownShown = null; paused = false;
  // snap once to the shared chase target; countdown and race use the identical camera afterwards
  const p = race.player; camDesired.set(p.pos.x - Math.sin(p.yaw) * 6, p.pos.y + 3.1, p.pos.z - Math.cos(p.yaw) * 6); camera.position.copy(camDesired); camLook.set(p.pos.x + Math.sin(p.yaw) * 5, p.pos.y + 1.1, p.pos.z + Math.cos(p.yaw) * 5); camera.lookAt(camLook); camera.fov = 60; camera.updateProjectionMatrix();
  ui.setPhase('countdown');
}

function toMenu() {
  paused = false; if (race) { for (const k of race.karts) vfx.detachKart(k); race.clear(); } vfx.clear(); atmosphere.setSpeedFx(0, false, 0);
  if (garage) { garage.root.visible = true; garage.setLod('showcase'); }
  snapGarageCamera();
  ui.setPhase('menu'); camera.fov = 40; camera.updateProjectionMatrix();
}

function onEvent(type, data = {}) {
  audio.event(type, data);
  if (!data.k) return;
  vfx.event(type, data);
  if (['go', 'driftBoost', 'nitro', 'trickLanded', 'gate', 'pad'].includes(type)) atmosphere.setSpeedFx(1, true, type === 'gate' ? 0.6 : 1);
  if (!data.k.isPlayer) return;
  const p = data.k;
  if (type === 'go') ui.banner(data.rocket ? '完美起步！' : 'GO!');
  if (type === 'driftBoost') ui.banner(['出弯小喷！', '出弯中喷！', '出弯大喷！'][data.tier - 1]);
  if (type === 'nitro') ui.banner('氮气喷射！');
  if (type === 'trickStart') ui.banner('空中特技！', false, 0.8);
  if (type === 'trickLanded') ui.banner('空中特技! +500');
  if (type === 'gate') ui.banner(data.high ? '高门超频 · Lv.3！' : `极性光门 · Lv.${p.overdrive}`);
  if (type === 'rocketWarn') ui.banner('警告：干扰弹接近 · 按 Q 护盾反弹！', true, 2.4);
  if (type === 'reflect') ui.banner('护盾反弹命中！');
  if (type === 'rocketHit') ui.banner('被铅笔火箭击中！', true);
  if (type === 'itemPickup') ui.tutorial('获得道具！按 E 释放，遭遇干扰弹时按 Q 护盾反弹');
  if (type === 'lap') {
    if (data.lap > 0) { const t = race.time - lastLapStart, best = Number(localStorage.getItem('rp_best_lap')); if (!Number.isFinite(best) || best <= 0 || t < best) localStorage.setItem('rp_best_lap', String(t)); ui.banner(`第 ${data.lap} 圈 ${fmt(t)}`); }
    lastLapStart = race.time;
  }
  if (type === 'jump' && race.difficulty === 'rookie') ui.tutorial('腾空啦！按 Space 或 F 做 360° 特技，落地获得大喷');
  if (type === 'wall' || type === 'bump') ui.tutorial('擦墙导流：车身会沿路缘顺滑回正，不会卡停', 2.2);
}

ui = new UI(gdd, world, {
  audio,
  selectDriver: setGarage, start: startRace, resume: () => { paused = false; ui.setPhase('playing'); }, menu: toMenu,
  weather: () => atmosphere.cycleMood(), cruise: (on) => { cruise = on; }, resetCamera: resetGarageCamera,
});
document.querySelector('#loading')?.remove();
race = new Race(world, gdd, scene, onEvent);
race.vfx = vfx;

window.addEventListener('keydown', (e) => {
  if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
  if (e.repeat) return; keys.add(e.code);
  if (e.code === 'KeyM') { audio.toggleMute(); ui.syncMute(); }
  if (e.code === 'Escape' && race.phase !== 'idle') { if (document.body.dataset.phase === 'pause') { paused = false; ui.setPhase('playing'); } else if (document.body.dataset.phase === 'playing' || document.body.dataset.phase === 'countdown') { paused = true; ui.setPhase('pause'); } }
  if (e.code === 'KeyE') input.item = true; if (e.code === 'KeyQ') input.shield = true; if (e.code === 'KeyX') input.skill = true;
  if (e.code === 'Space' || e.code === 'KeyF') { if (race.player && !race.player.grounded) input.trick = true; else if (e.code === 'Space') input.nitro = true; }
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => keys.clear());
function readInput() {
  input.throttle = keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0; input.brake = keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0;
  input.steer = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
  input.drift = keys.has('ShiftLeft') || keys.has('ShiftRight');
  if (!keys.has('Space')) input.nitro = false; if (!keys.has('Space') && !keys.has('KeyF')) input.trick = false;
}

canvas.addEventListener('pointerdown', () => { drag = true; }); window.addEventListener('pointerup', () => { drag = false; });
window.addEventListener('pointermove', (e) => { if (drag && document.body.dataset.phase === 'menu') { yaw -= e.movementX * 0.006; pitch = Math.max(0.05, Math.min(0.65, pitch + e.movementY * 0.004)); } });

function updateCamera(dt) {
  const phase = document.body.dataset.phase;
  if (phase === 'menu' || phase === 'ftue') {
    const g = garage.root.position, r = 5.8;
    if (cruise && !drag) yaw += dt * 0.32;
    // Hero view is anchored to the car's real track heading: front-right 35°, looking back
    // down the start straight. The arch remains behind the car and can never block the lens.
    const a = garage.root.rotation.y + 0.58 + (yaw - 0.72);
    camDesired.set(g.x + Math.sin(a) * r, g.y + 1.55 + pitch * 3.2, g.z + Math.cos(a) * r); camera.position.lerp(camDesired, Math.min(1, dt * 5)); camLook.lerp(new THREE.Vector3(g.x, g.y + 0.85, g.z), Math.min(1, dt * 6)); camera.lookAt(camLook);
  } else if (race.player && (phase === 'countdown' || phase === 'playing' || phase === 'pause' || phase === 'finished')) {
    const p = race.player, boosting = p.boostT > 0, back = boosting ? 6.35 : 6.0;
    camDesired.set(p.pos.x - Math.sin(p.yaw) * back, p.pos.y + 3.1, p.pos.z - Math.cos(p.yaw) * back);
    const pr = world.project(camDesired.x, camDesired.z, p.s, p.pos.y); camDesired.y = Math.max(camDesired.y, p.pos.y + 2.85, pr.y + 2.2);
    camera.position.lerp(camDesired, Math.min(1, dt * 7));
    const target = new THREE.Vector3(p.pos.x + Math.sin(p.yaw) * 5, p.pos.y + 1.1, p.pos.z + Math.cos(p.yaw) * 5); camLook.lerp(target, Math.min(1, dt * 9)); camera.lookAt(camLook);
    camera.fov += ((boosting ? 66 : 60) - camera.fov) * Math.min(1, dt * 4); camera.updateProjectionMatrix();
  }
}

function resize() { const w = window.innerWidth, h = window.innerHeight, pr = Math.min(window.devicePixelRatio || 1, 1.5); renderer.setPixelRatio(pr); renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); atmosphere.resize(w, h, pr); }
window.addEventListener('resize', resize); resize();
const clock = new THREE.Clock();
function frame() {
  // Survival rule: the next frame is scheduled before any gameplay/UI code can throw.
  requestAnimationFrame(frame);
  const dt = Math.min(clock.getDelta(), 0.05);
  if (!paused) { readInput(); race.step(dt, input); }
  if (race.phase === 'playing' && document.body.dataset.phase === 'countdown') ui.setPhase('playing');
  if (race.phase === 'countdown') {
    const n = Math.ceil(race.countdown - 1); if (n !== countdownShown && n >= 1 && n <= 3) { countdownShown = n; audio.countdown(n); const c = document.querySelector('#countdown'); c.textContent = n; c.className = ''; void c.offsetWidth; c.className = 'pop'; }
  } else if (document.querySelector('#countdown').textContent) { document.querySelector('#countdown').textContent = ''; }
  if (race.phase === 'playing' && race.difficulty === 'rookie') {
    const p = race.player;
    if (race.time > 1 && race.time < 1.1 && p.nitro < 1) ui.tutorial('入弯按住 Shift + A/D 漂移集气，松手触发出弯喷射');
    if (p.nitro >= 1 && !p._nitroTip) { p._nitroTip = true; ui.tutorial('氮气已满 1 格！按 Space 释放涡轮冲刺'); }
  }
  const now = performance.now() * 0.001;
  vfx.update(dt, now, { karts: race.karts, mood: atmosphere.mood, paused, floorY: race.player ? race.player.groundY ?? race.player.pos.y : 0 });
  atmosphere.setSpeedFx(1, !!race.player && race.player.boostT > 0 && !paused, 0);
  if (race.phase === 'finished' && document.body.dataset.phase !== 'finished') { ui.setPhase('finished'); ui.showResult(race); }
  if (document.body.dataset.phase === 'finished') { document.querySelector('#toast')?.style.setProperty('display', 'none'); document.querySelector('#banner')?.classList.remove('show'); document.querySelector('#tutorial')?.classList.remove('show'); }
  audio.update(dt, { phase: document.body.dataset.phase, player: race.player, laps: race.laps });
  ui.update(dt, race); ui.overhead(race, camera); updateCamera(dt);
  if (vfx.shake > 0.001) { const t = performance.now() * 0.001, s = vfx.shake; camera.position.x += (Math.sin(t * 61.0) + Math.sin(t * 37.0)) * 0.028 * s; camera.position.y += (Math.sin(t * 53.0) + Math.sin(t * 29.0)) * 0.024 * s; }
  const focus = document.body.dataset.phase === 'menu' || document.body.dataset.phase === 'ftue' ? garage.root.position : (race.player ? race.player.pos : garage.root.position);
  world.update(dt, performance.now() * 0.001);
  atmosphere.update(dt, focus);
  atmosphere.render();
}
requestAnimationFrame(frame);

let meshCount = 0; scene.traverse((o) => { if (o.isMesh) meshCount++; });
window.__RACE_DEBUG__ = {
  scene, world, race: () => race,
  stats: () => ({
    mode: 'asset', gameMode: 'M4_stunt_gates', lookdev: atmosphere.lookdev === true, moods: atmosphere.moods, sceneMeshes: meshCount, wheelCount: race.player ? race.player.rig.wheels.length : 4, assetDebug: assetDebug(),
    rivalCount: race.karts.length ? race.karts.length - 1 : 2, distanceMoved: race.player ? race.player.distance : 0, speed: race.player ? Math.hypot(race.player.vx, race.player.vz) : 0,
    phase: document.body.dataset.phase, overdriveLevel: race.player ? race.player.overdrive : 0, stuntsLanded: race.player ? race.player.stunts : 0, gatesCleared: race.player ? race.player.gates : 0,
    audit: world.audit, trackLength: world.L, kartCount: race.karts.length,
  }),
};
