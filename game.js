/* 坦克对战 —— 纯静态单文件游戏
 * 玩法：左摇杆开坦克，右按钮开火。90 秒内先打中对方 3 次获胜。
 */
(function () {
  'use strict';

  var cv = document.getElementById('game');
  var ctx = cv.getContext('2d');
  var W = 0, H = 0, DPR = 1;

  /* ================= 世界参数 ================= */
  var MAP = 100;                 // 地图逻辑边长
  var cell = 0;                  // 每逻辑单位对应的像素（含缩放）
  var view = { x: MAP / 2, y: MAP / 2, zoom: 1 };

  var TANK_R = 2.6;              // 坦克半径（逻辑单位）
  var TANK_SPEED = 26;           // 前进速度 单位/秒
  var TANK_TURN = 2.9;           // 转向速度 弧度/秒
  var BULLET_SPEED = 62;
  var BULLET_R = 0.45;
  var FIRE_CD = 0.55;            // 开火冷却
  var ROUND_TIME = 90;
  var WIN_SCORE = 3;

  /* ================= 地图：墙 ================= */
  // 用若干矩形块拼出一张有走廊、有掩体的地图（逻辑坐标 0~100）
  var WALLS = [
    // 外墙
    { x: 0, y: 0, w: 100, h: 3 },
    { x: 0, y: 97, w: 100, h: 3 },
    { x: 0, y: 0, w: 3, h: 100 },
    { x: 97, y: 0, w: 3, h: 100 },
    // 内部掩体
    { x: 18, y: 16, w: 22, h: 3 },
    { x: 60, y: 16, w: 22, h: 3 },
    { x: 18, y: 16, w: 3, h: 16 },
    { x: 79, y: 16, w: 3, h: 16 },
    { x: 40, y: 30, w: 20, h: 3 },
    { x: 14, y: 44, w: 20, h: 3 },
    { x: 66, y: 44, w: 20, h: 3 },
    { x: 14, y: 44, w: 3, h: 14 },
    { x: 83, y: 44, w: 3, h: 14 },
    { x: 44, y: 52, w: 3, h: 16 },
    { x: 53, y: 52, w: 3, h: 16 },
    { x: 24, y: 70, w: 20, h: 3 },
    { x: 56, y: 70, w: 20, h: 3 },
    { x: 70, y: 78, w: 14, h: 3 },
    { x: 20, y: 78, w: 14, h: 3 },
    // 角落小掩体
    { x: 45, y: 30, w: 10, h: 3 },
  ];

  /* ================= 音效（WebAudio 合成） ================= */
  var audio = null;
  function initAudio() {
    if (audio) return;
    try { audio = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { audio = null; }
  }
  function beep(freq, dur, type, vol) {
    if (!audio) return;
    var o = audio.createOscillator(), g = audio.createGain();
    o.type = type || 'square';
    o.frequency.value = freq;
    g.gain.value = vol || 0.045;
    o.connect(g); g.connect(audio.destination);
    var t = audio.currentTime;
    g.gain.setValueAtTime(g.gain.value, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.start(t); o.stop(t + dur);
  }
  function sfxShoot() { beep(220, 0.09, 'square', 0.05); }
  function sfxHit() { beep(90, 0.28, 'sawtooth', 0.08); }
  function sfxBump() { beep(140, 0.06, 'triangle', 0.03); }

  /* ================= 实体 ================= */
  var player, ai, bullets, particles, scoreYou, scoreAi, timeLeft, running, level = 'normal', keys = {};

  var ENEMY_LEVEL = {
    easy:   { aimErr: 0.34, react: 0.9,  speed: 0.72, fireCd: 1.25, lead: 0.25 },
    normal: { aimErr: 0.16, react: 0.45, speed: 0.9,  fireCd: 0.9,  lead: 0.6 },
    hard:   { aimErr: 0.06, react: 0.2,  speed: 1.0,  fireCd: 0.7,  lead: 1.0 },
  };

  function makeTank(x, y, ang, color) {
    return {
      x: x, y: y, ang: ang, color: color,
      cd: 0, hitFlash: 0,
      // AI 用
      think: 0, targetAng: ang, moveDir: 1, strafeTimer: 0,
    };
  }

  function reset() {
    player = makeTank(14, 84, -Math.PI / 4, '#4ea8ff');
    ai = makeTank(86, 16, Math.PI * 0.75, '#ff5a6e');
    bullets = [];
    particles = [];
    scoreYou = 0;
    scoreAi = 0;
    timeLeft = ROUND_TIME;
    updateHud();
  }

  /* ================= 工具 ================= */
  var TAU = Math.PI * 2;
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function angDiff(a, b) { var d = (b - a + Math.PI) % TAU; if (d < 0) d += TAU; return d - Math.PI; }
  function dist(ax, ay, bx, by) { return Math.hypot(ax - bx, ay - by); }

  function circleHitWall(x, y, r) {
    for (var i = 0; i < WALLS.length; i++) {
      var w = WALLS[i];
      var cx = clamp(x, w.x, w.x + w.w);
      var cy = clamp(y, w.y, w.y + w.h);
      if ((x - cx) * (x - cx) + (y - cy) * (y - cy) < r * r) return true;
    }
    return false;
  }

  /** 尝试移动，带分轴滑动 */
  function tryMove(t, nx, ny) {
    var moved = false;
    if (!circleHitWall(nx, t.y, TANK_R)) { t.x = nx; moved = true; }
    if (!circleHitWall(t.x, ny, TANK_R)) { t.y = ny; moved = true; }
    if (!moved && Math.random() < 0.12) sfxBump();
    return moved;
  }

  function fire(t, isPlayer) {
    if (t.cd > 0) return false;
    t.cd = isPlayer ? FIRE_CD : ENEMY_LEVEL[level].fireCd;
    var muzzle = TANK_R + 1.2;
    bullets.push({
      x: t.x + Math.cos(t.ang) * muzzle,
      y: t.y + Math.sin(t.ang) * muzzle,
      vx: Math.cos(t.ang) * BULLET_SPEED,
      vy: Math.sin(t.ang) * BULLET_SPEED,
      owner: isPlayer ? 'you' : 'ai',
      life: 3,
    });
    // 后坐力火花
    for (var i = 0; i < 6; i++) {
      var a = t.ang + (Math.random() - 0.5) * 0.7;
      particles.push({ x: t.x + Math.cos(t.ang) * muzzle, y: t.y + Math.sin(t.ang) * muzzle,
        vx: Math.cos(a) * 14, vy: Math.sin(a) * 14, life: 0.25, t: 0, c: '#ffd98a', r: 1.1 });
    }
    sfxShoot();
    return true;
  }

  function explode(x, y, color, n) {
    for (var i = 0; i < (n || 18); i++) {
      var a = Math.random() * TAU, sp = 12 + Math.random() * 26;
      particles.push({ x: x, y: y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp,
        life: 0.4 + Math.random() * 0.5, t: 0, c: color, r: 0.8 + Math.random() * 1.4 });
    }
    sfxHit();
  }

  /* ================= 输入：左摇杆 ================= */
  var stick = document.getElementById('stick');
  var knob = document.getElementById('knob');
  var stickVec = { x: 0, y: 0 };
  var stickId = null;
  var STICK_R = 48;

  function stickStart(e) {
    e.preventDefault();
    stickId = e.pointerId;
    stick.setPointerCapture(e.pointerId);
    stickMove(e);
  }
  function stickMove(e) {
    if (e.pointerId !== stickId) return;
    e.preventDefault();
    var r = stick.getBoundingClientRect();
    var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    var dx = e.clientX - cx, dy = e.clientY - cy;
    var len = Math.hypot(dx, dy) || 1;
    var k = Math.min(1, len / STICK_R);
    stickVec.x = (dx / len) * k;
    stickVec.y = (dy / len) * k;
    knob.style.transform = 'translate(' + (stickVec.x * STICK_R) + 'px,' + (stickVec.y * STICK_R) + 'px)';
  }
  function stickEnd(e) {
    if (e.pointerId !== stickId) return;
    stickId = null;
    stickVec.x = 0; stickVec.y = 0;
    knob.style.transform = 'translate(0,0)';
  }
  stick.addEventListener('pointerdown', stickStart);
  stick.addEventListener('pointermove', stickMove);
  stick.addEventListener('pointerup', stickEnd);
  stick.addEventListener('pointercancel', stickEnd);

  /* ================= 输入：开火键 ================= */
  var fireBtn = document.getElementById('fire');
  var firing = false;
  fireBtn.addEventListener('pointerdown', function (e) {
    e.preventDefault();
    firing = true;
    initAudio();
    if (running) fire(player, true);
  });
  fireBtn.addEventListener('pointerup', function () { firing = false; });
  fireBtn.addEventListener('pointercancel', function () { firing = false; });
  fireBtn.addEventListener('pointerleave', function () { firing = false; });

  /* 键盘（桌面调试用） */
  window.addEventListener('keydown', function (e) {
    keys[e.code] = true;
    if (e.code === 'Space' && running) { e.preventDefault(); fire(player, true); }
  });
  window.addEventListener('keyup', function (e) { keys[e.code] = false; });

  /* ================= 玩家更新 ================= */
  function updatePlayer(dt) {
    var turn = 0, move = 0;
    if (stickId !== null) {
      // 摇杆：往右推=右转，往上推=前进（推得越远越快）
      turn = stickVec.x;
      move = -stickVec.y;
    } else {
      if (keys.KeyA || keys.ArrowLeft) turn -= 1;
      if (keys.KeyD || keys.ArrowRight) turn += 1;
      if (keys.KeyW || keys.ArrowUp) move += 1;
      if (keys.KeyS || keys.ArrowDown) move -= 1;
    }
    turn = clamp(turn, -1, 1);
    move = clamp(move, -1, 1);

    player.ang += turn * TANK_TURN * dt;
    if (Math.abs(move) > 0.06) {
      var sp = TANK_SPEED * move;
      tryMove(player, player.x + Math.cos(player.ang) * sp * dt, player.y + Math.sin(player.ang) * sp * dt);
    }
    player.cd = Math.max(0, player.cd - dt);
    if (firing && running) fire(player, true);
    player.hitFlash = Math.max(0, player.hitFlash - dt);
  }

  /* ================= AI ================= */
  function canSee(a, b) {
    // 沿射线采样，检查是否被墙挡住
    var steps = 18;
    for (var i = 1; i < steps; i++) {
      var t = i / steps;
      var x = a.x + (b.x - a.x) * t;
      var y = a.y + (b.y - a.y) * t;
      if (circleHitWall(x, y, 0.6)) return false;
    }
    return true;
  }

  function updateAI(dt) {
    var cfg = ENEMY_LEVEL[level];
    ai.cd = Math.max(0, ai.cd - dt);
    ai.hitFlash = Math.max(0, ai.hitFlash - dt);
    ai.think -= dt;

    var sees = canSee(ai, player);
    var d = dist(ai.x, ai.y, player.x, player.y);

    if (ai.think <= 0) {
      ai.think = cfg.react + Math.random() * 0.25;

      if (sees) {
        // 瞄准：按玩家速度做提前量，再加误差
        var leadT = d / BULLET_SPEED * cfg.lead;
        var tx = player.x + Math.cos(player.ang) * TANK_SPEED * leadT;
        var ty = player.y + Math.sin(player.ang) * TANK_SPEED * leadT;
        var want = Math.atan2(ty - ai.y, tx - ai.x);
        ai.targetAng = want + (Math.random() - 0.5) * cfg.aimErr;
        // 太近就往后退，太远就靠近
        if (d < 14) ai.moveDir = -1;
        else if (d > 34) ai.moveDir = 1;
        else ai.moveDir = Math.random() < 0.5 ? 1 : -1;
      } else {
        // 看不见：朝玩家方向摸索前进
        ai.targetAng = Math.atan2(player.y - ai.y, player.x - ai.x) + (Math.random() - 0.5) * 0.7;
        ai.moveDir = 0.85;
      }
      ai.strafeTimer = 0.6 + Math.random() * 0.9;
      ai.strafeDir = Math.random() < 0.5 ? 1 : -1;
    }

    // 转向
    var diff = angDiff(ai.ang, ai.targetAng);
    var turnRate = TANK_TURN * 1.05;
    ai.ang += clamp(diff, -turnRate * dt, turnRate * dt);

    // 移动
    var speed = TANK_SPEED * cfg.speed * ai.moveDir;
    if (Math.abs(diff) < 1.0) {
      var beforeX = ai.x, beforeY = ai.y;
      var ok = tryMove(ai, ai.x + Math.cos(ai.ang) * speed * dt, ai.y + Math.sin(ai.ang) * speed * dt);
      if (!ok && Math.abs(beforeX - ai.x) < 1e-4 && Math.abs(beforeY - ai.y) < 1e-4) {
        // 卡住了，换方向绕
        ai.targetAng += (Math.random() < 0.5 ? 1 : -1) * (0.9 + Math.random());
        ai.moveDir = 1;
        ai.think = 0.25;
      }
    }

    // 开火：看得见且大致对着
    if (sees && Math.abs(diff) < 0.18 + cfg.aimErr * 0.5) fire(ai, false);
  }

  /* AI 的 strafeDir 需要初始化 */
  function ensureAiFields() { if (ai && ai.strafeDir === undefined) ai.strafeDir = 1; }

  /* ================= 子弹 ================= */
  function updateBullets(dt) {
    for (var i = bullets.length - 1; i >= 0; i--) {
      var b = bullets[i];
      b.life -= dt;
      // 分步推进，避免高速穿透
      var step = dt / 3;
      var dead = false;
      for (var s = 0; s < 3; s++) {
        b.x += b.vx * step;
        b.y += b.vy * step;
        if (circleHitWall(b.x, b.y, BULLET_R)) {
          explode(b.x, b.y, '#c9d6e4', 7);
          dead = true; break;
        }
        var target = b.owner === 'you' ? ai : player;
        if (dist(b.x, b.y, target.x, target.y) < TANK_R + BULLET_R) {
          target.hitFlash = 0.35;
          explode(target.x, target.y, b.owner === 'you' ? '#4ea8ff' : '#ff5a6e', 26);
          if (b.owner === 'you') scoreYou++; else scoreAi++;
          updateHud();
          dead = true;
          if (scoreYou >= WIN_SCORE || scoreAi >= WIN_SCORE) endRound();
          break;
        }
      }
      if (dead || b.life <= 0) bullets.splice(i, 1);
    }
  }

  function updateParticles(dt) {
    for (var i = particles.length - 1; i >= 0; i--) {
      var p = particles[i];
      p.t += dt;
      if (p.t >= p.life) { particles.splice(i, 1); continue; }
      p.x += p.vx * dt; p.y += p.vy * dt;
      p.vx *= 0.94; p.vy *= 0.94;
    }
  }

  /* ================= 绘制 ================= */
  function resize() {
    var w = window.innerWidth, h = window.innerHeight;
    DPR = Math.min(window.devicePixelRatio || 1, 2);
    cv.width = Math.floor(w * DPR);
    cv.height = Math.floor(h * DPR);
    cv.style.width = w + 'px';
    cv.style.height = h + 'px';
    W = w; H = h;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    // 缩放：保证整张地图可见，再留一点边
    cell = Math.min(W, H * 1.15) / MAP * 0.98;
    if (W / H < 0.8) cell = W / MAP * 0.98;
  }
  window.addEventListener('resize', resize);

  function toScreen(x, y) {
    return {
      x: (x - view.x) * cell + W / 2,
      y: (y - view.y) * cell + H / 2,
    };
  }

  function drawBackground() {
    var g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#12192a');
    g.addColorStop(1, '#080c14');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }

  function drawMap() {
    // 地面
    var p0 = toScreen(0, 0), p1 = toScreen(MAP, MAP);
    ctx.fillStyle = '#0e1420';
    ctx.fillRect(p0.x, p0.y, p1.x - p0.x, p1.y - p0.y);

    // 网格
    ctx.strokeStyle = 'rgba(90,120,160,.10)';
    ctx.lineWidth = 1;
    for (var i = 0; i <= MAP; i += 10) {
      var a = toScreen(i, 0), b = toScreen(i, MAP);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      var c = toScreen(0, i), d = toScreen(MAP, i);
      ctx.beginPath(); ctx.moveTo(c.x, c.y); ctx.lineTo(d.x, d.y); ctx.stroke();
    }

    // 墙
    for (var k = 0; k < WALLS.length; k++) {
      var w = WALLS[k];
      var s = toScreen(w.x, w.y);
      var ww = w.w * cell, hh = w.h * cell;
      ctx.fillStyle = '#1d2734';
      ctx.fillRect(s.x, s.y, ww, hh);
      ctx.strokeStyle = 'rgba(150,180,210,.32)';
      ctx.lineWidth = 1.4;
      ctx.strokeRect(s.x + 0.7, s.y + 0.7, ww - 1.4, hh - 1.4);
    }
  }

  function drawTank(t, isPlayer) {
    var p = toScreen(t.x, t.y);
    var r = TANK_R * cell;

    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(t.ang);

    // 阴影
    ctx.fillStyle = 'rgba(0,0,0,.45)';
    ctx.beginPath(); ctx.ellipse(1.5, 2, r * 1.05, r * 0.9, 0, 0, TAU); ctx.fill();

    // 炮管
    ctx.fillStyle = t.hitFlash > 0 ? '#ffe1e1' : '#b9c7d6';
    ctx.fillRect(r * 0.35, -r * 0.16, r * 1.75, r * 0.32);

    // 车体
    var g = ctx.createLinearGradient(-r, -r, r, r);
    var base = isPlayer ? ['#6fc0ff', '#2a6ba8'] : ['#ff8a9b', '#b0243a'];
    g.addColorStop(0, t.hitFlash > 0 ? '#ffffff' : base[0]);
    g.addColorStop(1, t.hitFlash > 0 ? '#ffdddd' : base[1]);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(-r * 0.82, -r * 0.72, r * 1.64, r * 1.44, r * 0.34)
                  : ctx.rect(-r * 0.82, -r * 0.72, r * 1.64, r * 1.44);
    ctx.fill();

    // 炮塔
    ctx.fillStyle = 'rgba(255,255,255,.28)';
    ctx.beginPath(); ctx.arc(0, 0, r * 0.46, 0, TAU); ctx.fill();

    // 履带
    ctx.fillStyle = 'rgba(10,18,28,.75)';
    ctx.fillRect(-r * 0.86, -r * 0.74, r * 1.72, r * 0.2);
    ctx.fillRect(-r * 0.86, r * 0.54, r * 1.72, r * 0.2);

    ctx.restore();

    // 受击光圈
    if (t.hitFlash > 0) {
      ctx.strokeStyle = 'rgba(255,255,255,' + (t.hitFlash * 1.6).toFixed(2) + ')';
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(p.x, p.y, r * (1.3 + (0.35 - t.hitFlash) * 2.4), 0, TAU); ctx.stroke();
    }

    // 名字
    ctx.fillStyle = isPlayer ? 'rgba(120,190,255,.85)' : 'rgba(255,130,150,.85)';
    ctx.font = '600 ' + Math.round(cell * 2.4) + 'px system-ui,sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(isPlayer ? '你' : 'AI', p.x, p.y - r * 1.9);
  }

  function drawBullets() {
    for (var i = 0; i < bullets.length; i++) {
      var b = bullets[i];
      var p = toScreen(b.x, b.y);
      // 拖尾
      var tp = toScreen(b.x - b.vx * 0.025, b.y - b.vy * 0.025);
      var g = ctx.createLinearGradient(tp.x, tp.y, p.x, p.y);
      var col = b.owner === 'you' ? '110,180,255' : '255,120,140';
      g.addColorStop(0, 'rgba(' + col + ',0)');
      g.addColorStop(1, 'rgba(' + col + ',1)');
      ctx.strokeStyle = g;
      ctx.lineWidth = Math.max(2, cell * 0.7);
      ctx.beginPath(); ctx.moveTo(tp.x, tp.y); ctx.lineTo(p.x, p.y); ctx.stroke();

      ctx.fillStyle = '#fff';
      ctx.beginPath(); ctx.arc(p.x, p.y, Math.max(1.5, cell * 0.42), 0, TAU); ctx.fill();
    }
  }

  function drawParticles() {
    for (var i = 0; i < particles.length; i++) {
      var p = particles[i];
      var s = toScreen(p.x, p.y);
      var a = 1 - p.t / p.life;
      ctx.globalAlpha = Math.max(0, a);
      ctx.fillStyle = p.c;
      ctx.beginPath(); ctx.arc(s.x, s.y, Math.max(1, p.r * cell * a), 0, TAU); ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  /* ================= HUD ================= */
  var elScoreYou = document.getElementById('scoreYou');
  var elScoreAi = document.getElementById('scoreAi');
  var elTimer = document.getElementById('timer');
  function updateHud() {
    elScoreYou.textContent = scoreYou;
    elScoreAi.textContent = scoreAi;
  }
  function fmtTime(t) {
    t = Math.max(0, t);
    var m = Math.floor(t / 60), s = Math.floor(t % 60);
    return m + ':' + (s < 10 ? '0' + s : s);
  }

  /* ================= 流程 ================= */
  var overlay = document.getElementById('overlay');
  var overlayTitle = overlay.querySelector('h1');
  var overlayTip = overlay.querySelector('p');
  var startBtn = document.getElementById('startBtn');

  function startRound() {
    initAudio();
    if (audio && audio.state === 'suspended') audio.resume();
    reset();
    running = true;
    overlay.classList.add('hide');
  }

  function endRound() {
    running = false;
    var win = scoreYou > scoreAi;
    var tie = scoreYou === scoreAi;
    overlayTitle.textContent = tie ? '平局' : win ? '你赢了' : '你输了';
    overlayTip.innerHTML = '比分 <b style="color:#ffd98a">' + scoreYou + ' : ' + scoreAi + '</b><br>再来一局？';
    startBtn.textContent = '再来一局';
    overlay.classList.remove('hide');
  }

  document.getElementById('level').addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (!b) return;
    level = b.dataset.lv;
    Array.prototype.forEach.call(this.children, function (c) { c.classList.toggle('on', c === b); });
  });
  startBtn.addEventListener('click', startRound);

  /* ================= 主循环 ================= */
  var last = 0;
  function loop(now) {
    if (!last) last = now;
    var dt = Math.min(0.05, (now - last) / 1000);
    last = now;

    if (running) {
      ensureAiFields();
      updatePlayer(dt);
      updateAI(dt);
      updateBullets(dt);
      updateParticles(dt);
      timeLeft -= dt;
      elTimer.textContent = fmtTime(timeLeft);
      if (timeLeft <= 0) { endRound(); }
    } else {
      updateParticles(dt);
    }

    drawBackground();
    drawMap();
    if (player) { drawTank(player, true); drawTank(ai, false); }
    drawBullets();
    drawParticles();

    requestAnimationFrame(loop);
  }

  reset();
  resize();
  // 开局前也画一帧静态画面
  drawBackground(); drawMap(); drawTank(player, true); drawTank(ai, false);
  requestAnimationFrame(loop);
})();
