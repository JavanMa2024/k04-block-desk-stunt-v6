const $ = (s) => document.querySelector(s);
const fmt = (t) => { if (!Number.isFinite(t)) return '--:--.---'; const m = Math.floor(t / 60), s = t - m * 60; return `${String(m).padStart(2, '0')}:${s.toFixed(3).padStart(6, '0')}`; };
const ITEM = { spring: ['弹', '弹簧震波'], nitro: ['N', '涡轮氮气'], rocket: ['✎', '铅笔火箭'], magnet: ['磁', '磁铁冲刺'] };
const DIFFS = [['rookie', '新手'], ['normal', '标准'], ['master', '大师']];
const SKILLS = ['橡皮护盾', '弹簧震波', '铅笔火箭'];
const WEATHER = { day: '☀ 晨光窗影', sunset: '🌅 暖阳午后', night: '🌙 温馨台灯夜' };

export class UI {
  constructor(gdd, world, handlers) {
    this.gdd = gdd; this.world = world; this.h = handlers;
    this.drivers = gdd.assets?.drivers || gdd.drivers; this.karts = gdd.assets?.karts || gdd.karts;
    this.selected = 0; this.difficulty = localStorage.getItem('rp_difficulty') || 'normal'; this.bannerT = 0; this.tutorialT = 0;
    this.muted = false; this.cruise = false; this.rankKey = ''; this.audio = handlers.audio || null;
    this.buildMenu(); this.bind(); this.drawMinimapBase(); this.setPhase('menu'); this.syncMute();
    if (!localStorage.getItem('rp_ftue_seen')) this.openFtue();
  }

  setPhase(p) { document.body.dataset.phase = p; if (this.audio) this.audio.setPhase(p); }
  syncMute() {
    this.muted = !!(this.audio && this.audio.muted); const b = $('[data-action="mute"]'); if (!b) return;
    b.classList.toggle('active', this.muted); b.title = this.muted ? '取消静音' : '静音'; b.setAttribute('aria-label', b.title);
  }

  buildMenu() {
    const stats = [[0.86, 0.82, 0.84], [0.8, 0.92, 0.95], [1, 0.88, 0.7]];
    $('#driver-cards').innerHTML = this.drivers.map((d, i) => {
      const k = this.karts[i], s = stats[i % 3];
      return `<button class="driver-card ${i === this.selected ? 'active' : ''}" data-driver="${i}" aria-label="选择${d.name}与${k.name}">
        <img src="./art/ui_thumb_pair_${i + 1}.png" alt="${d.name}与${k.name}">
        <div class="info"><div class="identity"><b>${d.name}</b><small>${k.name}</small></div>
        <div class="stats"><span>极速</span><i><u style="width:${s[0] * 100}%"></u></i><span>加速</span><i><u style="width:${s[1] * 100}%"></u></i><span>操控</span><i><u style="width:${s[2] * 100}%"></u></i></div></div>
      </button>`;
    }).join('');
    const tracks = [...this.gdd.tracks.map((t, i) => ({ ...t, locked: false, i })), ...[
      { name: '橡皮擦峡谷', locked: true }, { name: '台灯云端环线', locked: true }, { name: '书脊雪山夜赛', locked: true },
    ].map((t, i) => ({ ...t, i: i + 1 }))];
    $('#track-cards').innerHTML = tracks.map((t, i) => `<button class="track-card ${i === 0 ? 'active' : ''} ${t.locked ? 'locked' : ''}" data-track="${i}" aria-label="${t.name}${t.locked ? '，未解锁' : ''}"><img src="./art/ui_thumb_track_${i + 1}.png" alt=""><b>${t.name}</b>${t.locked ? '<span class="lock">🔒</span>' : ''}</button>`).join('');
    $('#difficulty').innerHTML = DIFFS.map(([id, n]) => `<button class="ui-btn ui-pill ${id === this.difficulty ? 'active' : ''}" data-diff="${id}"><span>${n}</span></button>`).join('');
    const best = Number(localStorage.getItem('rp_best_lap')); $('#best-lap').textContent = `最佳圈 ${fmt(best)}`;
  }

  bind() {
    document.addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      const action = b.dataset.action;
      if (this.audio) this.audio.ui(action === 'start' || action === 'resume' ? 'confirm' : action === 'menu' || action === 'ftue-close' ? 'back' : 'click');
      if (b.dataset.driver !== undefined) { this.selected = Number(b.dataset.driver); this.buildMenu(); this.h.selectDriver(this.selected); }
      if (b.dataset.diff) { this.difficulty = b.dataset.diff; localStorage.setItem('rp_difficulty', this.difficulty); this.buildMenu(); if (document.body.classList.contains('ftue-open')) this.renderFtue(); }
      if (b.dataset.track !== undefined && Number(b.dataset.track) > 0) this.toast('这条赛道正在拼装中，敬请期待！');
      const a = b.dataset.action;
      if (a === 'start' || a === 'restart') this.h.start(this.selected, this.difficulty);
      if (a === 'resume') this.h.resume();
      if (a === 'menu') this.h.menu();
      if (a === 'weather') { const mood = this.h.weather(); this.toast(WEATHER[mood] || mood); }
      if (a === 'mute') { if (this.audio) this.audio.toggleMute(); this.syncMute(); this.toast(this.muted ? '🔇 已静音' : '🔊 声音已开启'); }
      if (a === 'cruise') { this.cruise = !this.cruise; b.classList.toggle('active', this.cruise); this.h.cruise(this.cruise); this.toast(this.cruise ? '🎥 巡游赏车已开启' : '🎥 巡游赏车已关闭'); }
      if (a === 'reset-camera') { this.h.resetCamera(); this.toast('📷 镜头已重置'); }
      if (a === 'ftue-open') this.openFtue();
      if (a === 'ftue-close') this.closeFtue();
      if (a === 'ftue-next') this.ftueNext();
      if (a === 'ftue-prev') { this.ftuePage = Math.max(0, this.ftuePage - 1); this.renderFtue(); }
      if (a === 'next-difficulty') { const order = ['rookie', 'normal', 'master'], n = order[Math.min(2, order.indexOf(this.difficulty) + 1)]; this.difficulty = n; localStorage.setItem('rp_difficulty', n); this.h.start(this.selected, n); }
    });
    let hover = null;
    document.addEventListener('pointerover', (e) => { const b = e.target.closest('button'); if (b && b !== hover) { hover = b; if (this.audio) this.audio.ui('hover'); } else if (!b) hover = null; });
  }

  toast(t) { const el = $('#toast'); el.textContent = t; el.style.display = 'block'; clearTimeout(this.toastTimer); this.toastTimer = setTimeout(() => { el.style.display = 'none'; }, 1800); }

  openFtue() { this.ftuePage = 0; this.prevPhase = document.body.dataset.phase; document.body.classList.add('ftue-open'); this.renderFtue(); }
  closeFtue() { localStorage.setItem('rp_ftue_seen', '1'); document.body.classList.remove('ftue-open'); this.setPhase(this.prevPhase === 'loading' ? 'menu' : (this.prevPhase || 'menu')); }
  ftueNext() { if (this.ftuePage < 2) { this.ftuePage++; this.renderFtue(); } else this.closeFtue(); }
  renderFtue() {
    const d = this.drivers[0], pages = [
      `<div class="ftue-page"><div class="ftue-hero"></div><h2>巨人书房里的玩具城醒了</h2><p>${this.gdd.world_bible}</p><p>直尺是桥，铅笔是塔，彩虹积木门廊在书桌上亮起。${d.name}已经戴好安全帽：敢不敢用一次漂亮的翻转，把速度拼到极限？</p></div>`,
      `<div class="ftue-page"><h2>操作与路线</h2><div class="keygrid"><div><kbd>W A S D</kbd> 加速 / 转向 / 刹车<br>倒计时最后 1 秒按住 W 完美起步</div><div><kbd>Shift</kbd> + 转向 漂移集气<br>蓝 → 橙 → 紫，松开出弯喷射</div><div><kbd>Space</kbd> 氮气大喷<br>腾空时也可触发 360° 特技</div><div><kbd>F</kbd> 空中特技<br>落地获得氮气与 1.35× 弹射</div><div><kbd>E</kbd> 道具　<kbd>Q</kbd> 护盾反弹　<kbd>X</kbd> 专属技能</div><div>短跳绕行：稳过低门 +1 档<br>长跳翻转：穿高门直达 Lv.3</div></div></div>`,
      `<div class="ftue-page"><h2>选择你的难度</h2><p>连续 7 秒没有穿门或完成特技，超频会掉一档。保持侵略性！</p><div class="diffgrid">${[['rookie', '新手', 'AI 0.82× · 首圈动态提示'], ['normal', '标准', 'AI 0.96× · 完整道具攻防'], ['master', '大师', 'AI 1.08× · 完美起步与特技压迫']].map(([id, n, t]) => `<button class="ui-btn ui-pill ${id === this.difficulty ? 'active' : ''}" data-diff="${id}"><span><b>${n}</b>${t}</span></button>`).join('')}</div></div>`,
    ];
    $('#ftue-page').innerHTML = pages[this.ftuePage]; $('#ftue-prev').style.visibility = this.ftuePage ? 'visible' : 'hidden'; $('#ftue-next span').textContent = this.ftuePage === 2 ? '进入车库' : '下一步';
  }

  banner(text, danger = false, dur = 1.5) { const b = $('#banner'); b.textContent = text; b.className = `show ${danger ? 'danger' : ''}`; this.bannerT = dur; }
  tutorial(text, dur = 4) { const t = $('#tutorial'); t.textContent = text; t.classList.add('show'); this.tutorialT = dur; }

  update(dt, race) {
    const p = race.player; if (!p) return;
    if (this.bannerT > 0) { this.bannerT -= dt; if (this.bannerT <= 0) $('#banner').className = ''; }
    if (this.tutorialT > 0) { this.tutorialT -= dt; if (this.tutorialT <= 0) $('#tutorial').classList.remove('show'); }
    $('#hud-pos').textContent = p.rank; $('#hud-total').textContent = race.karts.length;
    $('#hud-lap').textContent = Math.min(race.laps, p.lap + 1); $('#hud-laps').textContent = race.laps; $('#hud-time').textContent = fmt(race.time);
    const best = Number(localStorage.getItem('rp_best_lap')), bestText = Number.isFinite(best) && best > 0 ? fmt(best) : '--';
    $('#hud-best').textContent = bestText;
    const speed = Math.round(Math.hypot(p.vx, p.vz) * 3.6); $('#hud-speed').textContent = speed; $('#hud-speed-arc').style.strokeDashoffset = String(405 * (1 - Math.min(1, speed / 140)));
    const fills = [...$('#hud-nitro').querySelectorAll('i')]; fills.forEach((n, i) => n.style.setProperty('--fill', `${Math.max(0, Math.min(1, p.nitro - i)) * 100}%`));
    $('#hud-nitro').classList.toggle('ready', p.nitro >= 1);
    const db = $('#hud-drift'); db.style.width = `${Math.min(1, p.drift.t / 2.4) * 100}%`; db.style.background = ['#1cd8ff', '#ff8614', '#b842ff'][Math.max(0, p.drift.tier - 1)];
    const od = $('#hud-od'); od.querySelector('b').textContent = `Lv.${p.overdrive}`; od.querySelectorAll('i').forEach((n, i) => n.classList.toggle('on', i < p.overdrive));
    const item = p.item ? ITEM[p.item] : null; $('#hud-item-icon').textContent = item ? item[0] : '＋'; $('#hud-item-name').textContent = item ? item[1] : '无道具';
    const sh = $('.slot.shield'); sh.classList.toggle('ready', p.shieldCd <= 0); sh.classList.toggle('cooldown', p.shieldCd > 0); $('#hud-shield').textContent = p.shieldT > 0 ? `护盾 ${p.shieldT.toFixed(1)}s` : p.shieldCd > 0 ? `冷却 ${p.shieldCd.toFixed(0)}s` : '护盾就绪';
    const sk = $('.slot.skill'); sk.classList.toggle('ready', p.skillCd <= 0); sk.classList.toggle('cooldown', p.skillCd > 0); $('#hud-skill').textContent = SKILLS[p.idx] || '专属技能'; $('#hud-skill-fill').style.width = `${(1 - p.skillCd / 14) * 100}%`;
    const air = !p.grounded && p.pos.y - (p.groundY || p.pos.y) > 0.65; $('#air-hint').style.display = air && !p.trick.active ? 'block' : 'none';
    $('#wrong-way').style.display = p.wrongWay ? 'block' : 'none';
    $('#pause-rank').textContent = `${p.rank}/${race.karts.length}`; $('#pause-lap').textContent = `${Math.min(race.laps, p.lap + 1)}/${race.laps}`; $('#pause-best').textContent = bestText;
    this.renderRankings(race); this.drawMinimap(race);
  }

  renderRankings(race) {
    const rows = [...race.karts].sort((a, b) => a.rank - b.rank), key = rows.map((k) => `${k.idx}:${k.rank}`).join('|');
    if (key === this.rankKey) return; this.rankKey = key;
    const root = $('#hud-rankings'); root.innerHTML = '';
    rows.forEach((k) => { const row = document.createElement('div'); row.className = `rank-row ${k.isPlayer ? 'you' : ''}`; row.innerHTML = `<span class="rank-badge">${k.rank}</span><span>${k.driver.name}${k.isPlayer ? '（你）' : ''}</span>`; root.appendChild(row); });
  }

  drawMinimapBase() {
    const pts = this.world.segs.filter((_, n) => n % 6 === 0);
    const xs = pts.map((p) => p.x), zs = pts.map((p) => p.z); this.mm = { minX: Math.min(...xs), maxX: Math.max(...xs), minZ: Math.min(...zs), maxZ: Math.max(...zs), pts };
  }
  mmPoint(x, z) { const m = this.mm, c = $('#minimap'); return [14 + (x - m.minX) / (m.maxX - m.minX) * (c.width - 28), 14 + (z - m.minZ) / (m.maxZ - m.minZ) * (c.height - 28)]; }
  drawMinimap(race) {
    const c = $('#minimap'), ctx = c.getContext('2d'); ctx.clearRect(0, 0, c.width, c.height); ctx.lineJoin = 'round';
    ctx.beginPath(); this.mm.pts.forEach((p, i) => { const [x, y] = this.mmPoint(p.x, p.z); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); }); ctx.closePath();
    ctx.strokeStyle = '#1e2a4a'; ctx.lineWidth = 9; ctx.stroke(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 4; ctx.stroke();
    race.karts.forEach((k) => { const [x, y] = this.mmPoint(k.pos.x, k.pos.z); ctx.beginPath(); ctx.arc(x, y, k.isPlayer ? 7 : 5, 0, Math.PI * 2); ctx.fillStyle = k.isPlayer ? '#facc15' : ['#ef4444', '#7c3aed'][k.idx % 2]; ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke(); });
  }

  overhead(race, camera) {
    const root = $('#overhead-ranks'); root.innerHTML = '';
    if (race.phase !== 'playing' || document.body.dataset.phase !== 'playing') return;
    for (const k of race.karts) {
      const v = k.pos.clone(); v.y += 2.35; v.project(camera); if (v.z > 1 || Math.abs(v.x) > 1 || Math.abs(v.y) > 1) continue;
      const n = document.createElement('div'); n.className = `overhead-rank overhead-rank-badge p${k.rank}`; n.textContent = k.rank; n.style.left = `${(v.x * 0.5 + 0.5) * window.innerWidth}px`; n.style.top = `${(-v.y * 0.5 + 0.5) * window.innerHeight}px`; root.appendChild(n);
    }
  }

  showResult(race) {
    const p = race.player; $('#result-rank').textContent = p.rank; $('#result-title').textContent = p.rank === 1 ? '冠军！超频制霸' : p.rank === 2 ? '亚军！精彩对决' : '完赛！再拼一次';
    $('#result-list').innerHTML = race.ranking.map((k) => { const name = k.kartDef?.name || k.kart?.name || k.name || k.driver?.name || '车手'; return `<div class="result-row ${k.isPlayer ? 'you' : ''}"><span>${k.rank}. ${name}</span><span>${k.finished ? fmt(k.finishTime) : '行驶中'}</span></div>`; }).join('');
    $('#result-gains').innerHTML = `<div><small>完成特技</small><b>${p.stunts}</b></div><div><small>穿过光门</small><b>${p.gates}</b></div><div><small>超频等级</small><b>Lv.${p.overdrive}</b></div>`;
    const order = ['rookie', 'normal', 'master'], next = order[Math.min(2, order.indexOf(race.difficulty) + 1)];
    const btn = $('#next-difficulty'); btn.style.display = p.rank <= 2 && race.difficulty !== 'master' ? 'block' : 'none'; btn.querySelector('span').textContent = `晋级「${DIFFS.find((d) => d[0] === next)[1]}」`;
  }
}
export { fmt };
