// S08: CC0 samples + original 8-bit toy-percussion sequencer + dynamic race mix.
const FILES = {
  perfect_start: ['audio/perfect_start_1.ogg', 'audio/perfect_start_2.ogg'],
  ui_click: ['audio/ui_click_1.ogg', 'audio/ui_click_2.ogg'],
  item_hit: ['audio/item_hit_1.ogg', 'audio/item_hit_2.ogg'],
  warning_alert: ['audio/warning_alert_1.ogg', 'audio/warning_alert_2.wav'],
  bgm_victory: ['audio/bgm_victory.ogg'], bgm_defeat: ['audio/bgm_defeat.ogg'],
  wall_bump: ['audio/wall_bump_1.wav', 'audio/wall_bump_2.wav'],
  item_pickup: ['audio/item_pickup_1.wav', 'audio/item_pickup_2.wav'],
  shield_reflect: ['audio/shield_reflect.wav'], drift_slide: ['audio/drift_slide.wav'],
  nitro_burst: ['audio/nitro_burst.wav'], ramp_jump: ['audio/ramp_jump.wav'], ramp_land: ['audio/ramp_land.wav'],
  ui_hover: ['audio/ui_hover.wav'], ui_confirm: ['audio/ui_confirm.wav'], ui_back: ['audio/ui_back.wav'],
  checkpoint_lap: ['audio/checkpoint_lap.wav'], item_zap: ['audio/item_zap_1.ogg', 'audio/item_zap_2.ogg'],
};
const clamp = (v, a, b) => Math.max(a, Math.min(b, Number.isFinite(v) ? v : a));
const midi = (n) => 440 * Math.pow(2, (n - 69) / 12);
const rand = (a, b) => a + Math.random() * (b - a);
const MUTE_KEY = 'rp_audio_muted';

// D Mixolydian gives the toy cartridge a bright, slightly mischievous colour.
const MENU_CHORDS = [50, 48, 55, 45, 50, 48, 52, 45];
const MENU_MELODY = [
  [74, null, 78, null, 81, null, 78, 74, null, 76, null, 78, null, 74, null, null],
  [72, null, 76, null, 79, null, 76, 72, null, 74, null, 76, null, 79, null, null],
  [79, null, 83, null, 86, null, 83, 79, null, 81, null, 83, null, 79, null, null],
  [76, null, 69, null, 73, null, 76, null, 81, null, 76, null, 73, null, 69, null],
  [74, null, 78, null, 81, null, 86, null, 85, null, 81, null, 78, null, 74, null],
  [72, null, 76, null, 79, null, 84, null, 83, null, 79, null, 76, null, 72, null],
  [76, null, 79, null, 83, null, 88, null, 86, null, 83, null, 79, null, 76, null],
  [73, null, 76, null, 81, null, 85, null, 81, null, 76, null, 73, null, 69, null],
];
const RACE_CHORDS = [50, 50, 48, 55, 45, 45, 48, 52, 50, 50, 48, 55, 43, 45, 48, 50];
const RACE_A = [
  [74, null, 74, 78, null, 81, null, 78, 74, null, 76, null, 78, null, 81, null],
  [86, null, 85, null, 81, null, 78, null, 81, null, 78, null, 74, null, 76, null],
  [72, null, 72, 76, null, 79, null, 76, 72, null, 74, null, 76, null, 79, null],
  [83, null, 79, null, 74, null, 71, null, 74, null, 79, null, 83, null, 86, null],
  [69, null, 73, null, 76, null, 81, null, 85, null, 81, null, 76, null, 73, null],
  [69, null, 73, null, 76, null, 81, null, 88, null, 85, null, 81, null, 76, null],
  [72, null, 76, null, 79, null, 84, null, 83, null, 79, null, 76, null, 72, null],
  [76, null, 79, null, 83, null, 88, null, 86, null, 83, null, 79, null, 76, null],
];
const RACE_B = [
  [86, null, 81, null, 78, null, 81, null, 86, null, 90, null, 88, null, 86, null],
  [85, null, 81, null, 78, null, 74, null, 78, null, 81, null, 85, null, 88, null],
  [84, null, 79, null, 76, null, 79, null, 84, null, 88, null, 86, null, 84, null],
  [83, null, 79, null, 74, null, 79, null, 83, null, 86, null, 83, null, 79, null],
  [79, null, 83, null, 86, null, 91, null, 90, null, 86, null, 83, null, 79, null],
  [81, null, 85, null, 88, null, 93, null, 91, null, 88, null, 85, null, 81, null],
  [84, null, 88, null, 91, null, 96, null, 95, null, 91, null, 88, null, 84, null],
  [86, null, 81, null, 78, null, 74, null, 78, null, 81, null, 86, null, null, null],
];
const RACE_MELODY = [...RACE_A, ...RACE_B];

export function createAudio(gdd = {}) {
  const signature = gdd.audio_signature || {};
  const audio = {
    ctx: null, unlocked: false, muted: localStorage.getItem(MUTE_KEY) === '1', phase: document.body?.dataset.phase || 'menu', song: null,
    buffers: {}, timers: {}, lastTier: 0, driftOn: false, wallAt: -10, warnAt: -10, disposed: false,
  };
  let master, bgmGain, bgmFilter, sfxGain, engineGain, driftGain, driftFilter, engineA, engineB, engineFilter;
  let driftSample, driftNoise, scheduler = null, nextTime = 0, step = 0, noiseBuffer;

  const safe = (v, fallback = 0) => (Number.isFinite(v) ? v : fallback);
  const now = () => (audio.ctx ? audio.ctx.currentTime : 0);

  function ensureContext() {
    if (audio.ctx || audio.disposed) return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = audio.ctx = new Ctx();
    master = ctx.createGain(); master.gain.value = audio.muted ? 0 : 0.9;
    const limiter = ctx.createDynamicsCompressor(); limiter.threshold.value = -14; limiter.knee.value = 18; limiter.ratio.value = 5; limiter.attack.value = 0.004; limiter.release.value = 0.18;
    master.connect(limiter); limiter.connect(ctx.destination);
    bgmFilter = ctx.createBiquadFilter(); bgmFilter.type = 'lowpass'; bgmFilter.frequency.value = 6500; bgmFilter.Q.value = 0.5;
    bgmGain = ctx.createGain(); bgmGain.gain.value = 0; bgmFilter.connect(bgmGain); bgmGain.connect(master);
    sfxGain = ctx.createGain(); sfxGain.gain.value = 0.82; sfxGain.connect(master);
    noiseBuffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0); for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    buildContinuous(); loadSamples();
  }

  function buildContinuous() {
    const ctx = audio.ctx;
    // Crisp retro engine: quiet pulse + triangle, kept below every gameplay cue.
    engineFilter = ctx.createBiquadFilter(); engineFilter.type = 'lowpass'; engineFilter.frequency.value = 1300; engineFilter.Q.value = 1.2;
    engineGain = ctx.createGain(); engineGain.gain.value = 0; engineFilter.connect(engineGain); engineGain.connect(master);
    engineA = ctx.createOscillator(); engineA.type = 'square'; engineA.frequency.value = 70;
    engineB = ctx.createOscillator(); engineB.type = 'triangle'; engineB.frequency.value = 140;
    const a = ctx.createGain(); a.gain.value = 0.34; const b = ctx.createGain(); b.gain.value = 0.66;
    engineA.connect(a); engineB.connect(b); a.connect(engineFilter); b.connect(engineFilter); engineA.start(); engineB.start();
    // Drift bus: CC0 loop + synthesized band-passed tyre squeal.
    driftGain = ctx.createGain(); driftGain.gain.value = 0; driftGain.connect(sfxGain);
    driftFilter = ctx.createBiquadFilter(); driftFilter.type = 'bandpass'; driftFilter.frequency.value = 1400; driftFilter.Q.value = 3.5;
    const noiseGain = ctx.createGain(); noiseGain.gain.value = 0.5;
    driftNoise = ctx.createBufferSource(); driftNoise.buffer = noiseBuffer; driftNoise.loop = true; driftNoise.connect(driftFilter); driftFilter.connect(noiseGain); noiseGain.connect(driftGain); driftNoise.start();
  }

  async function loadSamples() {
    const ctx = audio.ctx;
    await Promise.all(Object.entries(FILES).map(async ([role, files]) => {
      audio.buffers[role] = [];
      for (const file of files) {
        try { const res = await fetch(`./${file}`); if (!res.ok) continue; const buf = await ctx.decodeAudioData(await res.arrayBuffer()); audio.buffers[role].push(buf); } catch (err) { /* optional sample: synth fallback remains */ }
      }
      if (role === 'drift_slide' && audio.buffers[role][0] && !driftSample) {
        driftSample = ctx.createBufferSource(); driftSample.buffer = audio.buffers[role][0]; driftSample.loop = true;
        const g = ctx.createGain(); g.gain.value = 0.9; driftSample.connect(g); g.connect(driftGain); driftSample.start();
      }
    }));
  }

  function tone(note, dur, type = 'square', vol = 0.1, when = now(), dest = sfxGain, slideTo = null) {
    if (!audio.ctx || !Number.isFinite(note) || !Number.isFinite(dur) || dur <= 0) return;
    const ctx = audio.ctx, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(note, when); if (Number.isFinite(slideTo)) o.frequency.exponentialRampToValueAtTime(Math.max(1, slideTo), when + dur);
    g.gain.setValueAtTime(0.0001, when); g.gain.linearRampToValueAtTime(vol, when + 0.006); g.gain.exponentialRampToValueAtTime(0.0001, when + dur);
    o.connect(g); g.connect(dest); o.start(when); o.stop(when + dur + 0.02);
  }

  function noiseHit(when, dur, vol, hp = 1800, dest = bgmFilter) {
    const ctx = audio.ctx; if (!ctx) return;
    const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = noiseBuffer; f.type = 'highpass'; f.frequency.value = hp; g.gain.setValueAtTime(vol, when); g.gain.exponentialRampToValueAtTime(0.0001, when + dur);
    s.connect(f); f.connect(g); g.connect(dest); s.start(when, Math.random() * 1.5, dur + 0.02);
  }

  function toyDrums(t, i, race) {
    const beat = i % 16, kick = race ? [0, 4, 8, 12, 10] : [0, 8, 10];
    if (kick.includes(beat)) tone(race ? 150 : 125, 0.11, 'sine', race ? 0.5 : 0.36, t, bgmFilter, 42);
    if (beat === 4 || beat === 12) { noiseHit(t, 0.11, race ? 0.26 : 0.16, 1500); tone(210, 0.07, 'triangle', 0.13, t, bgmFilter, 120); }
    if (race ? beat % 2 === 0 : beat % 4 === 2) noiseHit(t, 0.035, race ? 0.1 : 0.07, 5200);
    // toy wood-block / click accents
    if (beat === 3 || beat === 7 || beat === 11 || beat === 14) tone(beat === 14 ? 1560 : 1180, 0.035, 'square', race ? 0.07 : 0.05, t, bgmFilter);
  }

  function scheduleStep(song, t) {
    const race = song === 'race', melody = race ? RACE_MELODY : MENU_MELODY, chords = race ? RACE_CHORDS : MENU_CHORDS;
    const bar = Math.floor(step / 16) % melody.length, i = step % 16, root = chords[bar % chords.length];
    const n = melody[bar] && melody[bar][i];
    if (n != null && Number.isFinite(n)) {
      tone(midi(n), race ? 0.115 : 0.15, 'square', race ? 0.105 : 0.085, t, bgmFilter);
      if (i % 4 === 0 || race) tone(midi(n + 12), 0.07, 'square', race ? 0.028 : 0.02, t + 0.012, bgmFilter);
    }
    if (i % 2 === 0) tone(midi(root - 12), race ? 0.105 : 0.13, 'square', race ? 0.17 : 0.13, t, bgmFilter);
    if (i === 0 || i === 6 || i === 10) [0, 4, 7].forEach((iv) => tone(midi(root + iv), race ? 0.09 : 0.12, 'triangle', race ? 0.05 : 0.06, t, bgmFilter));
    if (race) { const arp = [0, 7, 12, 16][i % 4]; tone(midi(root + 12 + arp), 0.05, 'square', 0.03, t, bgmFilter); }
    toyDrums(t, i, race);
  }

  function setSong(song, immediate = false) {
    if (!audio.ctx || audio.song === song) return;
    audio.song = song; step = 0; nextTime = now() + (immediate ? 0.03 : 0.07);
    const g = bgmGain.gain, t = now(); g.cancelScheduledValues(t); g.setValueAtTime(Math.max(0.0001, g.value), t); g.linearRampToValueAtTime(0.36, t + 0.35);
    if (!scheduler) scheduler = setInterval(tick, 25);
  }
  function tick() {
    if (!audio.ctx || audio.ctx.state !== 'running' || !audio.song) return;
    const race = audio.song === 'race', base = safe(signature.race_bpm, 136), finalLap = audio.finalLap && race;
    const bpm = race ? base + (finalLap ? 12 : 0) : safe(signature.menu_bpm, 118), dur = 60 / bpm / 4;
    if (nextTime < now() - 0.25) nextTime = now() + 0.03; // tab was suspended
    while (nextTime < now() + 0.13) { scheduleStep(audio.song, nextTime); nextTime += dur; step++; }
  }

  function playSample(role, vol = 0.5, rate = 1, opt = {}) {
    const list = audio.buffers[role]; if (!audio.ctx || !list || !list.length) return null;
    const ctx = audio.ctx, s = ctx.createBufferSource(), g = ctx.createGain();
    s.buffer = list[Math.floor(Math.random() * list.length)]; s.playbackRate.value = clamp(rate, 0.2, 3); g.gain.value = clamp(vol, 0, 2);
    let out = g;
    if (opt.lowpass) { const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = opt.lowpass; f.Q.value = opt.q || 0.7; g.connect(f); out = f; }
    s.connect(g); out.connect(opt.dest || sfxGain); s.start(now() + (opt.delay || 0)); return s;
  }

  function chime(notes, gap = 0.055, vol = 0.12) { notes.forEach((n, i) => tone(midi(n), 0.22, 'square', vol, now() + i * gap)); }

  function uiSound(kind) {
    if (!audio.ctx) return;
    const role = { click: 'ui_click', hover: 'ui_hover', confirm: 'ui_confirm', back: 'ui_back' }[kind] || 'ui_click';
    playSample(role, kind === 'hover' ? 0.22 : kind === 'confirm' ? 0.5 : 0.38, rand(0.94, 1.06));
  }

  function event(type, data = {}) {
    if (!audio.ctx) return;
    const k = data.k, listener = audio.listener;
    let att = 1;
    if (k && listener && k !== listener) att = clamp(1 - Math.hypot(k.pos.x - listener.pos.x, k.pos.z - listener.pos.z) / 70, 0.08, 0.8);
    const player = !k || k === listener;
    switch (type) {
      case 'go': tone(midi(81), 0.5, 'square', 0.16); tone(midi(85), 0.5, 'square', 0.11, now() + 0.02); tone(midi(88), 0.55, 'square', 0.11, now() + 0.04); if (data.rocket) playSample('perfect_start', 0.5, rand(0.98, 1.05)); break;
      case 'driftBoost': playSample('nitro_burst', 0.34 + 0.1 * (data.tier || 1), 1.28 + 0.12 * (data.tier || 1)); chime([79 + data.tier * 2, 86 + data.tier * 2], 0.04, 0.06); break;
      case 'nitro': playSample('nitro_burst', 0.62, rand(0.96, 1.05)); noiseHit(now(), 0.5, 0.2, 900, sfxGain); break;
      case 'jump': playSample('ramp_jump', 0.5 * att, rand(0.95, 1.06)); break;
      case 'land': playSample('ramp_land', 0.5 * att, rand(0.92, 1.02)); tone(92, 0.16, 'sine', 0.22 * att, now(), sfxGain, 58); break;
      case 'trickStart': chime([76, 81, 88], 0.05, 0.07); break;
      case 'trickLanded': playSample('ramp_land', 0.55, 1.08); playSample('nitro_burst', 0.42, 1.2); chime([74, 78, 81, 86], 0.045, 0.1); break;
      case 'gate': chime(data.high ? [74, 78, 81, 86, 90] : [74, 81, 86], 0.04, data.high ? 0.11 : 0.08); playSample('checkpoint_lap', data.high ? 0.34 : 0.2, data.high ? 1.3 : 1.12); break;
      case 'pad': playSample('nitro_burst', 0.3, 1.36); break;
      case 'wall': case 'bump': {
        if (now() - audio.wallAt < 0.28) break; audio.wallAt = now();
        playSample('wall_bump', rand(0.18, 0.24) * att, rand(0.64, 0.76), { lowpass: 520, q: 0.7 }); break;
      }
      case 'itemPickup': playSample('item_pickup', 0.42 * att, rand(0.95, 1.07)); break;
      case 'shield': case 'shieldBlock': case 'skill': playSample('shield_reflect', 0.4 * att, type === 'skill' ? 1.12 : 0.96); break;
      case 'reflect': playSample('shield_reflect', 0.62, 1.18); playSample('item_zap', 0.3, 1.2); break;
      case 'rocketWarn': if (player && now() - audio.warnAt > 0.5) { audio.warnAt = now(); playSample('warning_alert', 0.6, 1); duck(0.16); } break;
      case 'rocketHit': case 'trapHit': playSample('item_hit', 0.6 * att, rand(0.82, 0.94)); playSample('item_zap', 0.3 * att, 0.9); break;
      case 'lap': if (player) { playSample('checkpoint_lap', 0.5, 1); if (data.lap < audio.laps - 1) chime([81, 85, 88], 0.06, 0.08); } break;
      case 'overdriveDown': if (player) tone(midi(69), 0.2, 'triangle', 0.12, now(), sfxGain, midi(57)); break;
      case 'finish': setSong(null); audio.song = null; bgmGain.gain.cancelScheduledValues(now()); bgmGain.gain.setTargetAtTime(0, now(), 0.18); playSample(data.rank === 1 ? 'bgm_victory' : 'bgm_defeat', 0.72, 1); break;
      default: break;
    }
  }

  function duck(amount) { if (!audio.ctx) return; const t = now(); bgmGain.gain.cancelScheduledValues(t); bgmGain.gain.setTargetAtTime(0.36 * amount, t, 0.03); bgmGain.gain.setTargetAtTime(0.36, t + 0.3, 0.12); }

  function countdown(n) { if (!audio.ctx) return; if (n > 0) { tone(midi(69), 0.13, 'square', 0.2); tone(midi(57), 0.13, 'square', 0.1); } else { tone(midi(81), 0.5, 'square', 0.18); tone(midi(85), 0.5, 'square', 0.12, now() + 0.015); } }

  function update(dt, state = {}) {
    if (!audio.ctx) return;
    const p = state.player || null, phase = state.phase || audio.phase, t = now();
    audio.phase = phase; audio.listener = p; audio.finalLap = !!(p && state.laps && p.lap >= state.laps - 1); audio.laps = state.laps || 3;
    if (phase === 'menu') setSong('menu'); else if (phase === 'countdown') { if (audio.song) { audio.song = null; bgmGain.gain.setTargetAtTime(0, t, 0.08); } } else if (phase === 'playing') setSong('race');
    const paused = phase === 'pause', finished = phase === 'finished', raceActive = phase === 'playing' && !paused && !finished && p;
    // Dynamic BGM: pause muffles and ducks; boosts open the filter.
    if (audio.song) {
      const boosting = !!(p && p.boostT > 0);
      bgmFilter.frequency.setTargetAtTime(paused ? 800 : boosting ? 9800 : 6500, t, paused ? 0.06 : 0.12);
      bgmGain.gain.setTargetAtTime(paused ? 0.36 * 0.32 : 0.36, t, paused ? 0.06 : 0.12);
    }
    // Engine follows real speed and boost, and is silent outside active racing.
    const speed = p ? Math.hypot(p.vx, p.vz) : 0, boost = p && p.boostT > 0 ? 1 : 0;
    const f = 62 + speed * 5.2 + boost * 36;
    engineA.frequency.setTargetAtTime(f, t, 0.05); engineB.frequency.setTargetAtTime(f * 2.01, t, 0.05); engineFilter.frequency.setTargetAtTime(900 + speed * 42 + boost * 900, t, 0.08);
    engineGain.gain.setTargetAtTime(raceActive ? 0.18 : 0, t, raceActive ? 0.08 : 0.03);
    // Continuous drift: loop + band-passed noise, with a hard 80 ms release.
    const d = p && p.drift, sliding = !!(raceActive && d && d.active && p.grounded && speed > 6);
    if (sliding) {
      const side = Math.abs(p.steer || 0), tier = d.tier || 0;
      driftGain.gain.setTargetAtTime(0.5 + tier * 0.07, t, 0.025);
      driftFilter.frequency.setTargetAtTime(1100 + clamp(side, 0, 1) * 700 + tier * 200, t, 0.05);
      if (driftSample) driftSample.playbackRate.setTargetAtTime(clamp(0.95 + speed / 100 + tier * 0.07, 0.95, 1.35), t, 0.06);
      if (tier > audio.lastTier) { const sets = [[81], [81, 85], [81, 85, 88, 96]]; chime(sets[tier - 1], 0.05, 0.13); }
    } else driftGain.gain.setTargetAtTime(0, t, 0.027);
    audio.lastTier = sliding ? (d.tier || 0) : 0;
  }

  function setMuted(value) {
    audio.muted = !!value; localStorage.setItem(MUTE_KEY, audio.muted ? '1' : '0');
    if (audio.ctx) master.gain.setTargetAtTime(audio.muted ? 0 : 0.9, now(), 0.02);
    return audio.muted;
  }

  function unlock() {
    if (audio.disposed) return;
    ensureContext(); if (!audio.ctx) return;
    const p = audio.ctx.resume?.(); if (p && p.catch) p.catch(() => {});
    audio.unlocked = true;
    // Start the right theme immediately on the first interaction, without waiting for a frame.
    setTimeout(() => { if (audio.phase === 'menu') setSong('menu'); else if (audio.phase === 'playing') setSong('race'); }, 0);
  }
  const unlockEvents = ['pointerdown', 'keydown', 'touchstart'];
  const onUnlock = () => { unlock(); if (audio.unlocked) unlockEvents.forEach((n) => window.removeEventListener(n, onUnlock, true)); };
  unlockEvents.forEach((n) => window.addEventListener(n, onUnlock, { capture: true, passive: true }));

  audio.update = update; audio.event = event; audio.ui = uiSound; audio.countdown = countdown; audio.setMuted = setMuted;
  audio.toggleMute = () => setMuted(!audio.muted); audio.unlock = unlock; audio.setPhase = (p) => { audio.phase = p; };
  audio.beep = (freq = 440, dur = 0.1, type = 'square', vol = 0.1) => tone(freq, dur, type, vol); // legacy compatibility
  audio.dispose = () => { audio.disposed = true; clearInterval(scheduler); unlockEvents.forEach((n) => window.removeEventListener(n, onUnlock, true)); audio.ctx?.close?.(); };
  return audio;
}
