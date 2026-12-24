/* Color Cascade — a 6x6 colour-matching puzzle.
   Single-file engine: layout, logic, animation, input. No network, no assets. */
(function (global) {
  'use strict';

  /* ------------------------------------------------------------------ *
   *  Constants
   * ------------------------------------------------------------------ */

  var COLS = 6;
  var ROWS = 6;
  var SHUFFLES = 3;
  var SUPPLY = 132;          // tiles available to feed the board
  var COMBO_WINDOW = 2200;   // ms between clears that still counts as a chain
  var COMBO_MIN_WINDOW = 1100;
  var COMBO_CAP = 5;
  var FALL_MS = 260;
  var POP_MS = 330;
  var LOCK_MS = 300;         // input is briefly held while tiles settle
  var SHAKE_MS = 340;
  var BEST_KEY = 'colorcascade.best.v1';

  var PALETTE = [
    { base: '#FF4D6D', light: '#FF8FA1', dark: '#BE1B3A' },
    { base: '#FFA726', light: '#FFC96B', dark: '#CC6A02' },
    { base: '#1FD98C', light: '#63EEB4', dark: '#07825A' },
    { base: '#38A8FF', light: '#7FD0FF', dark: '#1060BE' },
    { base: '#A265FF', light: '#C79BFF', dark: '#5F21C6' }
  ];

  /* ------------------------------------------------------------------ *
   *  Persistent best score (with a safe fallback)
   * ------------------------------------------------------------------ */

  var memoryBest = 0;

  function storageGet() {
    try {
      var raw = global.localStorage.getItem(BEST_KEY);
      var n = parseInt(raw, 10);
      return isFinite(n) && n > 0 ? n : 0;
    } catch (e) {
      return memoryBest;
    }
  }

  function storageSet(value) {
    memoryBest = value;
    try {
      global.localStorage.setItem(BEST_KEY, String(value));
    } catch (e) {
      /* private mode / disabled storage: the in-memory value keeps the session honest */
    }
  }

  /* ------------------------------------------------------------------ *
   *  DOM
   * ------------------------------------------------------------------ */

  var canvas = document.getElementById('board');
  var ctx = canvas.getContext('2d', { alpha: true });
  var wrap = document.getElementById('boardWrap');
  var hud = document.getElementById('hud');
  var scoreEl = document.getElementById('scoreValue');
  var bestEl = document.getElementById('bestValue');
  var shuffleBtn = document.getElementById('shuffleBtn');
  var shuffleCountEl = document.getElementById('shuffleCount');
  var hintEl = document.getElementById('hint');
  var muteBtn = document.getElementById('muteBtn');
  var pauseOverlay = document.getElementById('overlayPause');
  var resumeBtn = document.getElementById('resumeBtn');
  var overOverlay = document.getElementById('overlayOver');
  var finalScoreEl = document.getElementById('finalScore');
  var finalBestEl = document.getElementById('finalBest');
  var newBestBadge = document.getElementById('newBestBadge');
  var againBtn = document.getElementById('againBtn');
  var overTitleEl = document.getElementById('overTitle');

  var audio = global.CC && global.CC.audio ? global.CC.audio : { unlock: function () {}, clear: function () {}, invalid: function () {}, shuffle: function () {}, over: function () {}, click: function () {}, setMuted: function () {}, isMuted: function () { return false; } };

  /* ------------------------------------------------------------------ *
   *  State
   * ------------------------------------------------------------------ */

  var grid = [];              // grid[row][col] -> tile | null
  var tileId = 1;
  var clearing = [];          // tiles playing their pop-out animation
  var particles = [];
  var floaters = [];
  var selection = null;       // { cells:[{r,c}], color, size, cx, cy }
  var armed = false;          // pointer is down on the board
  var activePointer = null;

  var score = 0;
  var shownScore = 0;
  var scoreTween = { from: 0, to: 0, t0: -1e9, dur: 1 };
  var punch = 0;
  var best = storageGet();
  var bestAtStart = best;

  var combo = 0;
  var lastClearAt = -1e9;
  var shufflesLeft = SHUFFLES;
  var supply = SUPPLY;
  var supplyShown = SUPPLY;

  var state = 'play';         // play | paused | over
  var animUntil = 0;
  var pendingEndAt = 0;
  var pausedAt = 0;
  var hintDone = false;
  var needsShuffle = false;
  var boardFlash = { t0: -1e9, mag: 0 };
  var finalTween = null;
  var hasHover = false;
  try { hasHover = global.matchMedia('(hover: hover) and (pointer: fine)').matches; } catch (e) { hasHover = false; }

  /* ------------------------------------------------------------------ *
   *  Layout metrics
   * ------------------------------------------------------------------ */

  var m = {
    w: 0, h: 0, dpr: 1,
    side: 0, bx: 0, by: 0,
    pad: 0, gap: 0, cell: 0, radius: 0, shadowPad: 0
  };

  var sprites = [];
  var boardSprite = null;
  var spotlightGrad = null;
  var vignetteGrad = null;

  function roundRectPath(c, x, y, w, h, r) {
    var rr = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
    c.beginPath();
    c.moveTo(x + rr, y);
    c.lineTo(x + w - rr, y);
    c.arcTo(x + w, y, x + w, y + rr, rr);
    c.lineTo(x + w, y + h - rr);
    c.arcTo(x + w, y + h, x + w - rr, y + h, rr);
    c.lineTo(x + rr, y + h);
    c.arcTo(x, y + h, x, y + h - rr, rr);
    c.lineTo(x, y + rr);
    c.arcTo(x, y, x + rr, y, rr);
    c.closePath();
  }

  function cellX(col) { return m.bx + m.pad + col * (m.cell + m.gap); }
  function cellY(row) { return m.by + m.pad + row * (m.cell + m.gap); }
  function cellCX(col) { return cellX(col) + m.cell * 0.5; }
  function cellCY(row) { return cellY(row) + m.cell * 0.5; }

  /* ------------------------------------------------------------------ *
   *  Tile sprites (one offscreen canvas per colour, rebuilt on resize)
   * ------------------------------------------------------------------ */

  function buildBoardSprite() {
    var pad = m.side * 0.075;
    var full = m.side + pad * 2;
    var dpr = m.dpr;
    var cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.ceil(full * dpr));
    cv.height = Math.max(1, Math.ceil(full * dpr));
    var g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.translate(pad, pad);

    var r = m.side * 0.045;

    g.save();
    g.shadowColor = 'rgba(0, 0, 0, 0.5)';
    g.shadowBlur = m.side * 0.07;
    g.shadowOffsetY = m.side * 0.016;
    roundRectPath(g, 0, 0, m.side, m.side, r);
    g.fillStyle = 'rgba(9, 12, 24, 0.62)';
    g.fill();
    g.restore();

    var grad = g.createLinearGradient(0, 0, 0, m.side);
    grad.addColorStop(0, 'rgba(255, 255, 255, 0.10)');
    grad.addColorStop(0.5, 'rgba(255, 255, 255, 0.045)');
    grad.addColorStop(1, 'rgba(255, 255, 255, 0.02)');
    roundRectPath(g, 0, 0, m.side, m.side, r);
    g.fillStyle = grad;
    g.fill();

    g.strokeStyle = 'rgba(255, 255, 255, 0.12)';
    g.lineWidth = Math.max(1, m.side * 0.0035);
    roundRectPath(g, 0, 0, m.side, m.side, r);
    g.stroke();

    /* sockets */
    var sr = m.radius * 0.92;
    for (var row = 0; row < ROWS; row++) {
      for (var col = 0; col < COLS; col++) {
        roundRectPath(g, m.pad + col * (m.cell + m.gap), m.pad + row * (m.cell + m.gap), m.cell, m.cell, sr);
        g.fillStyle = 'rgba(2, 4, 10, 0.26)';
        g.fill();
        g.strokeStyle = 'rgba(255, 255, 255, 0.028)';
        g.lineWidth = 1;
        g.stroke();
      }
    }

    boardSprite = { cv: cv, pad: pad, full: full };
  }

  function buildSprites() {
    sprites = [];
    var size = m.cell;
    if (size < 4) return;
    var pad = m.shadowPad;
    var full = size + pad * 2;
    var dpr = m.dpr;
    var radius = m.radius;

    for (var i = 0; i < PALETTE.length; i++) {
      var col = PALETTE[i];
      var cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.ceil(full * dpr));
      cv.height = Math.max(1, Math.ceil(full * dpr));
      var g = cv.getContext('2d');
      g.setTransform(dpr, 0, 0, dpr, 0, 0);

      /* drop shadow */
      g.save();
      g.shadowColor = 'rgba(2, 4, 12, 0.55)';
      g.shadowBlur = size * 0.28;
      g.shadowOffsetY = size * 0.11;
      roundRectPath(g, pad, pad, size, size, radius);
      g.fillStyle = '#000';
      g.fill();
      g.restore();

      /* body gradient */
      var body = g.createLinearGradient(0, pad, 0, pad + size);
      body.addColorStop(0, col.light);
      body.addColorStop(0.38, col.base);
      body.addColorStop(1, col.dark);
      roundRectPath(g, pad, pad, size, size, radius);
      g.fillStyle = body;
      g.fill();

      /* top gloss */
      g.save();
      roundRectPath(g, pad, pad, size, size, radius);
      g.clip();
      var gloss = g.createLinearGradient(0, pad, 0, pad + size * 0.62);
      gloss.addColorStop(0, 'rgba(255, 255, 255, 0.26)');
      gloss.addColorStop(0.55, 'rgba(255, 255, 255, 0.06)');
      gloss.addColorStop(1, 'rgba(255, 255, 255, 0)');
      g.fillStyle = gloss;
      g.fillRect(pad, pad, size, size);

      /* specular blob */
      var spec = g.createRadialGradient(
        pad + size * 0.34, pad + size * 0.2, size * 0.02,
        pad + size * 0.34, pad + size * 0.2, size * 0.46
      );
      spec.addColorStop(0, 'rgba(255, 255, 255, 0.20)');
      spec.addColorStop(1, 'rgba(255, 255, 255, 0)');
      g.fillStyle = spec;
      g.fillRect(pad, pad, size, size);

      /* bottom inner shade */
      var shade = g.createLinearGradient(0, pad + size * 0.55, 0, pad + size);
      shade.addColorStop(0, 'rgba(0, 0, 0, 0)');
      shade.addColorStop(1, 'rgba(0, 0, 0, 0.20)');
      g.fillStyle = shade;
      g.fillRect(pad, pad, size, size);
      g.restore();

      /* rim light */
      g.save();
      roundRectPath(g, pad + size * 0.012, pad + size * 0.012, size - size * 0.024, size - size * 0.024, radius * 0.94);
      g.strokeStyle = 'rgba(255, 255, 255, 0.30)';
      g.lineWidth = Math.max(1, size * 0.018);
      g.stroke();
      g.restore();

      sprites.push(cv);
    }

    buildBoardSprite();
  }

  function layout() {
    var rect = wrap.getBoundingClientRect();
    var w = Math.max(1, rect.width);
    var h = Math.max(1, rect.height);
    var dpr = Math.min(global.devicePixelRatio || 1, 2.5);

    m.w = w;
    m.h = h;
    m.dpr = dpr;

    var bw = Math.max(1, Math.round(w * dpr));
    var bh = Math.max(1, Math.round(h * dpr));
    if (canvas.width !== bw || canvas.height !== bh) {
      canvas.width = bw;
      canvas.height = bh;
    }

    var margin = Math.min(w, h) * 0.015;
    var side = Math.max(140, Math.min(w, h) - margin * 2);
    m.side = side;
    m.bx = (w - side) * 0.5;
    m.by = (h - side) * 0.5;
    m.pad = side * 0.03;
    m.gap = side * 0.0145;
    m.cell = (side - m.pad * 2 - m.gap * (COLS - 1)) / COLS;
    m.radius = m.cell * 0.245;
    m.shadowPad = m.cell * 0.34;

    spotlightGrad = null;
    vignetteGrad = null;
    buildSprites();

    /* keep the HUD aligned with the board instead of the viewport */
    var frame = Math.min(w - 4, side + Math.min(28, side * 0.06));
    hud.style.width = Math.max(200, Math.round(frame)) + 'px';

    /* in-flight pixel offsets belong to the old geometry */
    forEachTile(function (t) { t.ox = 0; t.oy = 0; t.t0 = -1e9; });
    clearing.length = 0;
    particles.length = 0;
    floaters.length = 0;
  }

  /* ------------------------------------------------------------------ *
   *  Grid helpers
   * ------------------------------------------------------------------ */

  function newTile(color) {
    return { id: tileId++, color: color, ox: 0, oy: 0, t0: -1e9, dur: FALL_MS, spin: -1e9 };
  }

  function forEachTile(fn) {
    for (var r = 0; r < ROWS; r++) {
      var row = grid[r];
      if (!row) continue;
      for (var c = 0; c < COLS; c++) {
        var t = row[c];
        if (t) fn(t, r, c);
      }
    }
  }

  function inside(r, c) { return r >= 0 && r < ROWS && c >= 0 && c < COLS; }

  function groupAt(r0, c0) {
    if (!inside(r0, c0)) return [];
    var start = grid[r0][c0];
    if (!start) return [];
    var color = start.color;
    var seen = new Uint8Array(ROWS * COLS);
    var stack = [r0 * COLS + c0];
    var out = [];
    seen[r0 * COLS + c0] = 1;
    while (stack.length) {
      var k = stack.pop();
      var r = (k / COLS) | 0;
      var c = k % COLS;
      out.push({ r: r, c: c });
      var nb = [[r - 1, c], [r + 1, c], [r, c - 1], [r, c + 1]];
      for (var i = 0; i < 4; i++) {
        var nr = nb[i][0];
        var nc = nb[i][1];
        if (!inside(nr, nc)) continue;
        var nk = nr * COLS + nc;
        if (seen[nk]) continue;
        var nt = grid[nr][nc];
        if (!nt || nt.color !== color) continue;
        seen[nk] = 1;
        stack.push(nk);
      }
    }
    return out;
  }

  function anyMove() {
    for (var r = 0; r < ROWS; r++) {
      for (var c = 0; c < COLS; c++) {
        if (!grid[r][c]) continue;
        if (groupAt(r, c).length >= 3) return true;
      }
    }
    return false;
  }

  function countTiles() {
    var n = 0;
    forEachTile(function () { n++; });
    return n;
  }

  function emptyGrid() {
    grid = [];
    for (var r = 0; r < ROWS; r++) {
      var row = [];
      for (var c = 0; c < COLS; c++) row.push(null);
      grid.push(row);
    }
  }

  function randomFill() {
    var guard = 0;
    do {
      emptyGrid();
      for (var r = 0; r < ROWS; r++) {
        for (var c = 0; c < COLS; c++) {
          grid[r][c] = newTile(Math.floor(Math.random() * PALETTE.length));
        }
      }
      guard++;
    } while (!anyMove() && guard < 80);
    if (!anyMove()) forceMove();
  }

  function forceMove() {
    /* guarantee at least one 3-group so a fresh board is never dead */
    for (var r = 0; r < ROWS; r++) {
      for (var c = 0; c + 2 < COLS; c++) {
        if (grid[r][c] && grid[r][c + 1] && grid[r][c + 2]) {
          var col = grid[r][c].color;
          grid[r][c + 1].color = col;
          grid[r][c + 2].color = col;
          return true;
        }
      }
    }
    return false;
  }

  /* ------------------------------------------------------------------ *
   *  Effects
   * ------------------------------------------------------------------ */

  function spawnParticles(cells, now, colorIdx) {
    var per = cells.length > 6 ? 7 : 9;
    for (var i = 0; i < cells.length; i++) {
      var cell = cells[i];
      var cx = cellCX(cell.c);
      var cy = cellCY(cell.r);
      for (var k = 0; k < per; k++) {
        if (particles.length > 520) break;
        var a = Math.random() * Math.PI * 2;
        var sp = m.cell * (1.1 + Math.random() * 2.9);
        particles.push({
          x: cx + (Math.random() - 0.5) * m.cell * 0.5,
          y: cy + (Math.random() - 0.5) * m.cell * 0.5,
          vx: Math.cos(a) * sp,
          vy: Math.sin(a) * sp - m.cell * 0.7,
          life: 0,
          dur: 420 + Math.random() * 480,
          size: m.cell * (0.09 + Math.random() * 0.16),
          color: colorIdx
        });
      }
    }
  }

  function burstParticles(amount) {
    var cx = m.bx + m.side * 0.5;
    var cy = m.by + m.side * 0.5;
    for (var k = 0; k < amount; k++) {
      if (particles.length > 560) break;
      var a = Math.random() * Math.PI * 2;
      var rad = m.side * (0.2 + Math.random() * 0.28);
      var sp = m.cell * (0.5 + Math.random() * 2.2);
      particles.push({
        x: cx + Math.cos(a) * rad,
        y: cy + Math.sin(a) * rad,
        vx: Math.cos(a) * sp,
        vy: Math.sin(a) * sp,
        life: 0,
        dur: 500 + Math.random() * 500,
        size: m.cell * (0.06 + Math.random() * 0.1),
        color: Math.floor(Math.random() * PALETTE.length)
      });
    }
  }

  function addFloater(x, y, text, sub, color, now, sizeScale) {
    floaters.push({
      x: x, y: y, text: text, sub: sub || '',
      color: color == null ? '#ffffff' : color,
      t0: now, dur: 1050, scale: sizeScale || 1
    });
  }

  /* ------------------------------------------------------------------ *
   *  Refill: new tiles drop in from above to keep the board full
   * ------------------------------------------------------------------ */

  function refillBoard(now) {
    if (supply <= 0) return;
    var step = m.cell + m.gap;
    var fresh = [];

    for (var c = 0; c < COLS; c++) {
      var empties = 0;
      for (var r = 0; r < ROWS; r++) if (!grid[r][c]) empties++;
      if (!empties) continue;

      var idx = 0;
      for (var row = 0; row < ROWS; row++) {
        if (grid[row][c]) continue;
        if (supply <= 0) break;
        var t = newTile(Math.floor(Math.random() * PALETTE.length));
        grid[row][c] = t;
        fresh.push(t);
        supply--;
        t.oy = -(step * (empties - idx) + step * 0.6);
        t.ox = 0;
        t.t0 = now + idx * 26;
        t.dur = FALL_MS + 110;
        idx++;
      }
    }

    /* a refill must never hand the player a dead board */
    var guard = 0;
    while (fresh.length && !anyMove() && guard < 60) {
      fresh[Math.floor(Math.random() * fresh.length)].color = Math.floor(Math.random() * PALETTE.length);
      guard++;
    }
  }

  function setNeedsShuffle(on) {
    if (needsShuffle === on) return;
    needsShuffle = on;
    shuffleBtn.classList.toggle('pulse', on);
    if (on) {
      hintEl.textContent = 'No moves left \u2014 shuffle to keep going';
      hintEl.classList.add('warn');
      hintEl.classList.remove('gone');
    } else {
      hintEl.classList.remove('warn');
      hintEl.classList.add('gone');
    }
  }

  /* ------------------------------------------------------------------ *
   *  Gravity: drop within columns, then slide whole columns left
   * ------------------------------------------------------------------ */

  function applyGravity(now) {
    var before = {};
    forEachTile(function (t, r, c) {
      before[t.id] = { x: cellCX(c), y: cellCY(r) };
    });

    /* 1. compact each column downwards */
    for (var c = 0; c < COLS; c++) {
      var write = ROWS - 1;
      for (var r = ROWS - 1; r >= 0; r--) {
        var t = grid[r][c];
        if (!t) continue;
        if (write !== r) {
          grid[write][c] = t;
          grid[r][c] = null;
        }
        write--;
      }
      for (var k = write; k >= 0; k--) grid[k][c] = null;
    }

    /* 2. pull non-empty columns together towards the left */
    var occupied = [];
    for (var cc = 0; cc < COLS; cc++) {
      for (var rr = 0; rr < ROWS; rr++) {
        if (grid[rr][cc]) { occupied.push(cc); break; }
      }
    }
    if (occupied.length < COLS) {
      var next = [];
      for (var i = 0; i < ROWS; i++) {
        var row = [];
        for (var j = 0; j < COLS; j++) row.push(null);
        next.push(row);
      }
      for (var col = 0; col < occupied.length; col++) {
        for (var row2 = 0; row2 < ROWS; row2++) {
          next[row2][col] = grid[row2][occupied[col]];
        }
      }
      grid = next;
    }

    /* 3. give every moved tile a pixel offset to animate out */
    forEachTile(function (t, r, c) {
      var p = before[t.id];
      if (!p) return;
      var nx = cellCX(c);
      var ny = cellCY(r);
      var dx = p.x - nx;
      var dy = p.y - ny;
      if (Math.abs(dx) < 0.6 && Math.abs(dy) < 0.6) {
        t.ox = 0;
        t.oy = 0;
        return;
      }
      var step = m.cell + m.gap;
      t.ox = dx;
      t.oy = dy;
      t.t0 = now;
      t.dur = FALL_MS + Math.min(150, (Math.abs(dy) / step) * 34 + (Math.abs(dx) / step) * 26);
    });
  }

  /* ------------------------------------------------------------------ *
   *  Scoring a clear
   * ------------------------------------------------------------------ */

  function commit(sel, now) {
    var cells = sel.cells;
    var n = cells.length;
    var color = sel.color;

    var window = comboWindow(combo);
    combo = (now - lastClearAt <= window) ? combo + 1 : 1;
    lastClearAt = now;
    var mult = Math.min(combo, COMBO_CAP);
    var gained = n * (n - 1) * mult;

    score += gained;
    scoreTween = { from: shownScore, to: score, t0: now, dur: 280 + Math.min(420, gained * 3) };
    punch = 1;

    if (score > best) {
      best = score;
      storageSet(best);
    }

    for (var i = 0; i < cells.length; i++) {
      var r = cells[i].r;
      var c = cells[i].c;
      var t = grid[r][c];
      if (!t) continue;
      grid[r][c] = null;
      clearing.push({
        color: t.color,
        x: cellCX(c),
        y: cellCY(r),
        t0: now + Math.random() * 45,
        dur: POP_MS
      });
    }

    spawnParticles(cells, now, color);

    addFloater(
      sel.cx, sel.cy, '+' + gained,
      mult > 1 ? 'COMBO \u00d7' + mult : '',
      PALETTE[color] ? PALETTE[color].light : '#fff',
      now, n >= 5 ? 1.18 : 1
    );

    if (n >= 5) {
      boardFlash.t0 = now;
      boardFlash.mag = Math.min(3.2, (n - 4) * 0.9);
    }

    audio.clear(n, mult);

    applyGravity(now);
    refillBoard(now);
    animUntil = now + LOCK_MS + 40;

    if (!hintDone) {
      hintDone = true;
      hintEl.classList.add('gone');
    }

    if (!anyMove()) {
      if (shufflesLeft > 0) {
        setNeedsShuffle(true);
      } else {
        pendingEndAt = now + 700;
      }
    }

    updateHud();
  }

  /* ------------------------------------------------------------------ *
   *  Shuffle
   * ------------------------------------------------------------------ */

  function comboWindow(c) {
    return Math.max(COMBO_MIN_WINDOW, COMBO_WINDOW - (c - 1) * 200);
  }

  function shuffleArray(a) {
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var tmp = a[i];
      a[i] = a[j];
      a[j] = tmp;
    }
  }

  function doShuffle() {
    var now = performance.now();
    if (state !== 'play' || shufflesLeft <= 0 || now < animUntil) return;

    var tiles = [];
    forEachTile(function (t) { tiles.push(t); });
    if (tiles.length < 3) return;

    shufflesLeft--;
    var colors = tiles.map(function (t) { return t.color; });
    var ok = false;

    for (var attempt = 0; attempt < 160 && !ok; attempt++) {
      shuffleArray(colors);
      for (var i = 0; i < tiles.length; i++) tiles[i].color = colors[i];
      ok = anyMove();
    }
    if (!ok) forceMove();

    for (var k = 0; k < tiles.length; k++) {
      tiles[k].spin = now + Math.random() * 90;
    }

    selection = null;
    armed = false;
    animUntil = now + 420;
    burstParticles(26);
    audio.shuffle();
    setNeedsShuffle(false);
    updateHud();

    if (!anyMove()) {
      /* a reshuffle is guaranteed to leave a move; this is only a safety net */
      if (shufflesLeft > 0) setNeedsShuffle(true);
      else pendingEndAt = now + 520;
    }
  }

  /* ------------------------------------------------------------------ *
   *  HUD
   * ------------------------------------------------------------------ */

  function updateHud() {
    var s = String(Math.round(shownScore));
    if (scoreEl.textContent !== s) scoreEl.textContent = s;

    var b = String(best);
    if (bestEl.textContent !== b) bestEl.textContent = b;

    var sc = String(shufflesLeft);
    if (shuffleCountEl.textContent !== sc) shuffleCountEl.textContent = sc;

    var dead = shufflesLeft <= 0 || state !== 'play';
    if (shuffleBtn.disabled !== dead) shuffleBtn.disabled = dead;
    if (shufflesLeft <= 0) shuffleBtn.classList.add('spent');
    else shuffleBtn.classList.remove('spent');
  }

  /* ------------------------------------------------------------------ *
   *  Pause / resume (state is frozen, never lost)
   * ------------------------------------------------------------------ */

  function shiftTime(d) {
    if (!d) return;
    animUntil += d;
    if (pendingEndAt) pendingEndAt += d;
    lastClearAt += d;
    boardFlash.t0 += d;
    scoreTween.t0 += d;
    if (finalTween) finalTween.t0 += d;
    forEachTile(function (t) {
      if (t.t0 > -1e8) t.t0 += d;
      if (t.spin > -1e8) t.spin += d;
    });
    for (var i = 0; i < clearing.length; i++) clearing[i].t0 += d;
    for (var j = 0; j < floaters.length; j++) floaters[j].t0 += d;
  }

  function pause() {
    if (state !== 'play') return;
    state = 'paused';
    pausedAt = performance.now();
    selection = null;
    armed = false;
    activePointer = null;
    pauseOverlay.hidden = false;
  }

  function resume() {
    if (state !== 'paused') return;
    shiftTime(performance.now() - pausedAt);
    state = 'play';
    pauseOverlay.hidden = true;
    lastTs = performance.now();
    audio.click();
  }

  /* ------------------------------------------------------------------ *
   *  End of run / restart
   * ------------------------------------------------------------------ */

  function endGame(now) {
    if (state !== 'play') return;
    state = 'over';
    pendingEndAt = 0;
    selection = null;
    armed = false;

    var isBest = score > bestAtStart;
    if (score > best) {
      best = score;
      storageSet(best);
    }

    finalBestEl.textContent = String(best);
    finalScoreEl.textContent = '0';
    finalTween = { from: 0, to: score, t0: now + 120, dur: Math.min(1150, 520 + score * 0.02) };
    newBestBadge.hidden = !isBest;
    overTitleEl.textContent = 'No moves left';
    overOverlay.hidden = false;

    audio.over(isBest);
    updateHud();
  }

  function restart() {
    overOverlay.hidden = true;
    pauseOverlay.hidden = true;

    state = 'play';
    score = 0;
    shownScore = 0;
    scoreTween = { from: 0, to: 0, t0: -1e9, dur: 1 };
    finalTween = null;
    punch = 0;
    combo = 0;
    lastClearAt = -1e9;
    shufflesLeft = SHUFFLES;
    supply = SUPPLY;
    supplyShown = SUPPLY;
    clearing.length = 0;
    particles.length = 0;
    floaters.length = 0;
    selection = null;
    armed = false;
    activePointer = null;
    pendingEndAt = 0;
    bestAtStart = best;
    setNeedsShuffle(false);

    var now = performance.now();
    animUntil = now + 140;
    randomFill();
    forEachTile(function (t, r, c) {
      t.spin = now + (r + c) * 16;
    });

    updateHud();
    audio.click();
  }

  /* ------------------------------------------------------------------ *
   *  Input
   * ------------------------------------------------------------------ */

  function pick(clientX, clientY) {
    var rect = canvas.getBoundingClientRect();
    var x = clientX - rect.left - m.bx - m.pad;
    var y = clientY - rect.top - m.by - m.pad;
    if (x < 0 || y < 0) return null;
    var step = m.cell + m.gap;
    var c = Math.floor(x / step);
    var r = Math.floor(y / step);
    if (!inside(r, c)) return null;
    if (x - c * step > m.cell + m.gap * 0.6) return null;
    if (y - r * step > m.cell + m.gap * 0.6) return null;
    return { r: r, c: c };
  }

  function inCells(sel, hit) {
    if (!sel || !hit) return false;
    for (var i = 0; i < sel.cells.length; i++) {
      if (sel.cells[i].r === hit.r && sel.cells[i].c === hit.c) return true;
    }
    return false;
  }

  function inSelection(hit) {
    return inCells(selection, hit);
  }

  function makeSelection(hit) {
    if (!grid[hit.r][hit.c]) return null;
    var cells = groupAt(hit.r, hit.c);
    if (!cells.length) return null;
    var cx = 0;
    var cy = 0;
    for (var i = 0; i < cells.length; i++) {
      cx += cellCX(cells[i].c);
      cy += cellCY(cells[i].r);
    }
    return {
      cells: cells,
      color: grid[hit.r][hit.c].color,
      size: cells.length,
      cx: cx / cells.length,
      cy: cy / cells.length
    };
  }

  function shakeSelection(sel, now) {
    for (var i = 0; i < sel.cells.length; i++) {
      var t = grid[sel.cells[i].r][sel.cells[i].c];
      if (t) t.shake = now;
    }
    audio.invalid();
  }

  canvas.addEventListener('pointerdown', function (e) {
    if (state !== 'play') return;
    if (e.button > 0) return;
    audio.unlock();
    if (activePointer !== null) return;

    var hit = pick(e.clientX, e.clientY);
    if (!hit) return;
    e.preventDefault();

    activePointer = e.pointerId;
    try { canvas.setPointerCapture(e.pointerId); } catch (err) {}

    if (performance.now() < animUntil) return;
    var sel = makeSelection(hit);
    if (!sel) return;
    selection = sel;
    armed = true;
  }, { passive: false });

  canvas.addEventListener('pointermove', function (e) {
    if (e.pointerId === activePointer) {
      if (!armed) return;
      var hit = pick(e.clientX, e.clientY);
      if (!hit || !inSelection(hit)) {
        selection = null;
        armed = false;
      }
      return;
    }
    if (hasHover && state === 'play' && e.pointerType === 'mouse') {
      var h = pick(e.clientX, e.clientY);
      var s = h ? makeSelection(h) : null;
      hover = (s && s.size >= 3) ? s : null;
    }
  }, { passive: true });

  canvas.addEventListener('pointerleave', function (e) {
    if (e.pointerId === activePointer) return;
    hover = null;
  });

  canvas.addEventListener('pointerup', function (e) {
    if (e.pointerId !== activePointer) return;
    activePointer = null;
    try { canvas.releasePointerCapture(e.pointerId); } catch (err) {}

    if (!armed || !selection) {
      armed = false;
      selection = null;
      return;
    }

    var hit = pick(e.clientX, e.clientY);
    var sel = selection;
    armed = false;
    selection = null;

    if (!hit || !inCells(sel, hit) || state !== 'play') return;

    var now = performance.now();
    if (now < animUntil) return;

    if (sel.size >= 3) commit(sel, now);
    else shakeSelection(sel, now);
  }, { passive: true });

  canvas.addEventListener('pointercancel', function (e) {
    if (e.pointerId !== activePointer) return;
    activePointer = null;
    armed = false;
    selection = null;
  });

  canvas.addEventListener('contextmenu', function (e) { e.preventDefault(); });

  shuffleBtn.addEventListener('click', function () { doShuffle(); });
  againBtn.addEventListener('click', function () { restart(); });
  resumeBtn.addEventListener('click', function () { resume(); });

  muteBtn.addEventListener('click', function () {
    audio.unlock();
    var muted = !audio.isMuted();
    audio.setMuted(muted);
    muteBtn.classList.toggle('muted', muted);
    muteBtn.setAttribute('aria-label', muted ? 'Unmute sound' : 'Mute sound');
    if (!muted) audio.click();
  });

  /* ------------------------------------------------------------------ *
   *  Easing
   * ------------------------------------------------------------------ */

  function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }
  function easeOutCubic(p) { var q = 1 - p; return 1 - q * q * q; }
  function easeOutQuad(p) { return 1 - (1 - p) * (1 - p); }
  function easeInQuad(p) { return p * p; }
  function easeOutBack(p) {
    var c1 = 1.42;
    var c3 = c1 + 1;
    return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2);
  }

  var FONT = 'ui-rounded, "SF Pro Rounded", "Segoe UI Variable Display", "Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif';

  /* ------------------------------------------------------------------ *
   *  Drawing
   * ------------------------------------------------------------------ */

  function drawTileSprite(idx, cx, cy, scale, alpha, glow, glowAmt) {
    var spr = sprites[idx];
    if (!spr) return;
    var full = m.cell + m.shadowPad * 2;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(cx, cy);
    if (scale !== 1) ctx.scale(scale, scale);
    if (glowAmt > 0) {
      ctx.shadowColor = glow;
      ctx.shadowBlur = m.cell * 0.62 * glowAmt;
    }
    ctx.drawImage(spr, -full * 0.5, -full * 0.5, full, full);
    ctx.restore();
  }

  function tileTransform(t, now) {
    var dx = 0;
    var dy = 0;
    var s = 1;
    var rot = 0;

    if (t.ox !== 0 || t.oy !== 0) {
      var p = clamp01((now - t.t0) / t.dur);
      if (p >= 1) {
        t.ox = 0;
        t.oy = 0;
      } else {
        var e = easeOutCubic(p);
        dx = t.ox * (1 - e);
        dy = t.oy * (1 - e);
      }
    }

    if (t.spin > -1e8) {
      var sp = (now - t.spin) / 360;
      if (sp >= 1) {
        t.spin = -1e9;
      } else {
        var q = clamp01(sp);
        s *= 0.2 + 0.8 * easeOutBack(q);
        rot = (1 - q) * (1 - q) * 0.9;
      }
    }

    if (t.shake) {
      var shp = (now - t.shake) / SHAKE_MS;
      if (shp >= 1) {
        t.shake = 0;
      } else {
        dx += Math.sin(shp * 34) * m.cell * 0.075 * (1 - shp);
      }
    }

    return { dx: dx, dy: dy, s: s, rot: rot };
  }

  function drawVignette() {
    if (!vignetteGrad) {
      var g = ctx.createRadialGradient(m.w * 0.5, m.h * 0.48, Math.min(m.w, m.h) * 0.25,
                                       m.w * 0.5, m.h * 0.5, Math.max(m.w, m.h) * 0.78);
      g.addColorStop(0, 'rgba(3, 5, 12, 0)');
      g.addColorStop(0.7, 'rgba(3, 5, 12, 0.18)');
      g.addColorStop(1, 'rgba(3, 5, 12, 0.55)');
      vignetteGrad = g;
    }
    ctx.fillStyle = vignetteGrad;
    ctx.fillRect(0, 0, m.w, m.h);
  }

  function drawSpotlight() {
    if (!spotlightGrad) {
      var cx = m.bx + m.side * 0.5;
      var cy = m.by + m.side * 0.5;
      spotlightGrad = ctx.createRadialGradient(cx, cy, m.side * 0.2, cx, cy, m.side * 1.0);
      spotlightGrad.addColorStop(0, 'rgba(120, 145, 255, 0.17)');
      spotlightGrad.addColorStop(0.5, 'rgba(98, 118, 225, 0.085)');
      spotlightGrad.addColorStop(1, 'rgba(60, 70, 160, 0)');
    }
    ctx.fillStyle = spotlightGrad;
    ctx.fillRect(0, 0, m.w, m.h);
  }

  function drawBoardPanel() {
    if (!boardSprite) return;
    ctx.drawImage(boardSprite.cv, m.bx - boardSprite.pad, m.by - boardSprite.pad,
                  boardSprite.full, boardSprite.full);
  }

  function drawTiles(now) {
    for (var r = 0; r < ROWS; r++) {
      for (var c = 0; c < COLS; c++) {
        var t = grid[r][c];
        if (!t) continue;
        var tf = tileTransform(t, now);
        var cx = cellCX(c) + tf.dx;
        var cy = cellCY(r) + tf.dy;
        if (tf.rot) {
          ctx.save();
          ctx.translate(cx, cy);
          ctx.rotate(tf.rot);
          ctx.translate(-cx, -cy);
          drawTileSprite(t.color, cx, cy, tf.s, 1, null, 0);
          ctx.restore();
        } else {
          drawTileSprite(t.color, cx, cy, tf.s, 1, null, 0);
        }
      }
    }
  }

  function drawClearing(now) {
    for (var i = 0; i < clearing.length; i++) {
      var cl = clearing[i];
      var p = (now - cl.t0) / cl.dur;
      if (p < 0 || p >= 1) continue;

      var s;
      var a;
      if (p < 0.3) {
        var q = p / 0.3;
        s = 1 + 0.3 * easeOutQuad(q);
        a = 1;
      } else {
        var q2 = (p - 0.3) / 0.7;
        s = 1.3 * (1 - easeInQuad(q2));
        a = 1 - q2;
      }

      drawTileSprite(cl.color, cl.x, cl.y, Math.max(0.001, s), a, PALETTE[cl.color].light, a);

      /* shock ring */
      var ringP = clamp01((p - 0.1) / 0.9);
      if (ringP > 0 && ringP < 1) {
        ctx.save();
        ctx.globalAlpha = (1 - ringP) * 0.42;
        ctx.strokeStyle = PALETTE[cl.color].light;
        ctx.lineWidth = Math.max(1, m.cell * 0.055 * (1 - ringP));
        ctx.beginPath();
        ctx.arc(cl.x, cl.y, m.cell * (0.42 + 0.85 * easeOutQuad(ringP)), 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  function drawSelection(now, sel, strong) {
    if (!sel) return;
    var col = PALETTE[sel.color];
    var pulse = 0.72 + 0.28 * Math.sin(now * 0.008);

    if (strong) {
      ctx.save();
      roundRectPath(ctx, m.bx, m.by, m.side, m.side, m.side * 0.045);
      ctx.clip();
      ctx.fillStyle = 'rgba(4, 6, 14, 0.34)';
      ctx.fillRect(m.bx, m.by, m.side, m.side);
      ctx.restore();

      for (var i = 0; i < sel.cells.length; i++) {
        var cell = sel.cells[i];
        var t = grid[cell.r][cell.c];
        if (!t) continue;
        drawTileSprite(t.color, cellCX(cell.c), cellCY(cell.r), 1.07, 1, col.light, 1);
      }
    }

    for (var k = 0; k < sel.cells.length; k++) {
      var cc = sel.cells[k];
      var x = cellX(cc.c);
      var y = cellY(cc.r);
      var inset = m.cell * 0.035;
      roundRectPath(ctx, x + inset, y + inset, m.cell - inset * 2, m.cell - inset * 2, m.radius * 0.92);
      ctx.strokeStyle = strong ? 'rgba(255, 255, 255, ' + (0.55 + 0.35 * pulse).toFixed(3) + ')' : 'rgba(255, 255, 255, 0.24)';
      ctx.lineWidth = Math.max(1.4, m.cell * (strong ? 0.036 : 0.026));
      ctx.stroke();
    }

    if (!strong || sel.size < 3) return;

    /* points preview */
    var mult = (now - lastClearAt <= comboWindow(combo)) ? Math.min(combo + 1, COMBO_CAP) : 1;
    var pts = sel.size * (sel.size - 1) * mult;
    var label = '+' + pts + (mult > 1 ? '  \u00d7' + mult : '');
    var fs = Math.max(11, m.cell * 0.34);
    ctx.save();
    ctx.font = '800 ' + fs.toFixed(1) + 'px ' + FONT;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    var tw = ctx.measureText(label).width;
    var pw = tw + fs * 1.1;
    var ph = fs * 1.7;

    var minRow = ROWS;
    var maxRow = 0;
    for (var b = 0; b < sel.cells.length; b++) {
      if (sel.cells[b].r < minRow) minRow = sel.cells[b].r;
      if (sel.cells[b].r > maxRow) maxRow = sel.cells[b].r;
    }
    var px = Math.max(m.bx + pw * 0.5 + 6, Math.min(m.bx + m.side - pw * 0.5 - 6, sel.cx));
    var above = cellY(minRow) - m.gap * 0.55 - ph * 0.5;
    var py;
    if (above - ph * 0.5 > m.by + m.pad * 0.9) {
      py = above;
    } else {
      py = Math.min(m.by + m.side - ph * 0.5 - 6, cellY(maxRow) + m.cell + m.gap * 0.55 + ph * 0.5);
    }

    ctx.globalAlpha = 0.96;
    roundRectPath(ctx, px - pw * 0.5, py - ph * 0.5, pw, ph, ph * 0.5);
    ctx.fillStyle = 'rgba(8, 11, 22, 0.82)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.fillText(label, px, py + fs * 0.04);
    ctx.restore();
  }

  function drawParticles() {
    if (!particles.length) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (var i = 0; i < particles.length; i++) {
      var p = particles[i];
      var k = 1 - p.life / p.dur;
      if (k <= 0) continue;
      var col = PALETTE[p.color] || PALETTE[0];
      ctx.globalAlpha = Math.min(1, k * 1.4) * 0.95;
      ctx.fillStyle = k > 0.55 ? col.light : col.base;
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(0.4, p.size * (0.35 + k * 0.75)), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawFloaters(now) {
    for (var i = 0; i < floaters.length; i++) {
      var f = floaters[i];
      var p = (now - f.t0) / f.dur;
      if (p < 0 || p >= 1) continue;

      var rise = m.cell * (0.35 + 0.75 * easeOutCubic(p));
      var a = p < 0.12 ? p / 0.12 : 1 - Math.max(0, (p - 0.45) / 0.55);
      var sc = (0.72 + 0.28 * easeOutBack(clamp01(p * 5))) * f.scale;
      var fs = Math.max(13, m.cell * 0.56);

      ctx.save();
      ctx.globalAlpha = clamp01(a);
      var fx = Math.max(m.bx + m.cell * 0.6, Math.min(m.bx + m.side - m.cell * 0.6, f.x));
      var fy = Math.max(m.by + m.cell * 0.85, Math.min(m.by + m.side - m.cell * 0.45, f.y - rise));
      ctx.translate(fx, fy);
      ctx.scale(sc, sc);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
      ctx.shadowBlur = fs * 0.5;
      ctx.shadowOffsetY = fs * 0.08;

      if (f.sub) {
        ctx.font = '800 ' + (fs * 0.42).toFixed(1) + 'px ' + FONT;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
        ctx.fillText(f.sub, 0, -fs * 0.62);
      }

      ctx.font = '800 ' + fs.toFixed(1) + 'px ' + FONT;
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(2, fs * 0.16);
      ctx.strokeStyle = 'rgba(6, 9, 18, 0.55)';
      ctx.strokeText(f.text, 0, 0);
      ctx.fillStyle = f.color;
      ctx.fillText(f.text, 0, 0);
      ctx.restore();
    }
  }

  function drawSupply(now) {
    supplyShown += (supply - supplyShown) * 0.18;
    if (Math.abs(supplyShown - supply) < 0.02) supplyShown = supply;
    var ratio = Math.max(0, Math.min(1, supplyShown / SUPPLY));
    var h = Math.max(2.5, m.side * 0.006);
    var w = m.side * 0.34;
    var x = m.bx + (m.side - w) * 0.5;
    var y = m.by + m.pad * 0.28;
    var r = h * 0.5;

    ctx.save();
    roundRectPath(ctx, x, y, w, h, r);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.07)';
    ctx.fill();

    if (ratio > 0.001) {
      var gw = Math.max(h, w * ratio);
      ctx.save();
      ctx.shadowColor = ratio < 0.22 ? 'rgba(255, 190, 110, 0.5)' : 'rgba(120, 170, 255, 0.55)';
      ctx.shadowBlur = h * 2.6;
      roundRectPath(ctx, x, y, gw, h, r);
      var g = ctx.createLinearGradient(x, 0, x + w, 0);
      if (ratio < 0.22) {
        g.addColorStop(0, 'rgba(255, 176, 92, 0.85)');
        g.addColorStop(1, 'rgba(255, 214, 130, 0.9)');
      } else {
        g.addColorStop(0, 'rgba(96, 196, 255, 0.8)');
        g.addColorStop(0.6, 'rgba(140, 150, 255, 0.8)');
        g.addColorStop(1, 'rgba(178, 124, 255, 0.85)');
      }
      ctx.fillStyle = g;
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  function draw(now) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(m.dpr, 0, 0, m.dpr, 0, 0);

    /* impact shake on big clears */
    var flashP = (now - boardFlash.t0) / 420;
    if (flashP >= 0 && flashP < 1) {
      var amp = boardFlash.mag * m.cell * 0.06 * Math.pow(1 - flashP, 2);
      ctx.translate(Math.sin(flashP * 46) * amp, Math.cos(flashP * 37) * amp * 0.6);
    }

    drawVignette();
    drawSpotlight();
    drawBoardPanel();
    drawSupply(now);

    ctx.save();
    roundRectPath(ctx, m.bx, m.by, m.side, m.side, m.side * 0.045);
    ctx.clip();
    drawTiles(now);
    drawClearing(now);
    ctx.restore();

    if (selection) drawSelection(now, selection, true);
    else if (hover) drawSelection(now, hover, false);
    drawParticles();
    drawFloaters(now);

    /* white bloom on the board after a huge group */
    if (flashP >= 0 && flashP < 1) {
      ctx.save();
      roundRectPath(ctx, m.bx, m.by, m.side, m.side, m.side * 0.045);
      ctx.clip();
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = 'rgba(190, 215, 255, ' + (boardFlash.mag * 0.05 * Math.pow(1 - flashP, 3)).toFixed(4) + ')';
      ctx.fillRect(m.bx, m.by, m.side, m.side);
      ctx.restore();
    }
  }

  /* ------------------------------------------------------------------ *
   *  Frame loop
   * ------------------------------------------------------------------ */

  var lastTs = 0;
  var lastShownInt = -1;
  var hover = null;
  var hadInteraction = false;

  function update(dt, now) {
    /* score counter */
    if (scoreTween.to !== scoreTween.from || scoreTween.to !== score) {
      /* keep the tween anchored to the live target */
    }
    var sp = clamp01((now - scoreTween.t0) / Math.max(1, scoreTween.dur));
    shownScore = scoreTween.from + (scoreTween.to - scoreTween.from) * easeOutCubic(sp);
    if (sp >= 1) {
      shownScore = scoreTween.to;
      scoreTween.from = scoreTween.to;
    }

    if (punch > 0) {
      punch = Math.max(0, punch - dt / 320);
      var sc = 1 + 0.13 * easeOutQuad(punch);
      scoreEl.style.transform = 'scale(' + sc.toFixed(3) + ')';
    } else if (scoreEl.style.transform !== 'scale(1)') {
      scoreEl.style.transform = 'scale(1)';
    }

    var shownInt = Math.round(shownScore);
    if (shownInt !== lastShownInt) {
      lastShownInt = shownInt;
      updateHud();
    }

    /* particles */
    var grav = m.cell * 3.4;
    for (var i = particles.length - 1; i >= 0; i--) {
      var p = particles[i];
      p.life += dt;
      if (p.life >= p.dur) {
        particles.splice(i, 1);
        continue;
      }
      var damp = Math.pow(0.14, dt / 1000);
      p.vx *= damp;
      p.vy = p.vy * damp + grav * (dt / 1000);
      p.x += p.vx * (dt / 1000);
      p.y += p.vy * (dt / 1000);
    }

    /* prune finished effects */
    for (var j = clearing.length - 1; j >= 0; j--) {
      if (now - clearing[j].t0 >= clearing[j].dur) clearing.splice(j, 1);
    }
    for (var k = floaters.length - 1; k >= 0; k--) {
      if (now - floaters[k].t0 >= floaters[k].dur) floaters.splice(k, 1);
    }

    /* deferred game over */
    if (state === 'play' && pendingEndAt && now >= pendingEndAt) {
      endGame(now);
    }

    /* end screen counter */
    if (state === 'over' && finalTween) {
      var fp = clamp01((now - finalTween.t0) / Math.max(1, finalTween.dur));
      var val = Math.round(finalTween.from + (finalTween.to - finalTween.from) * easeOutCubic(fp));
      var s = String(val);
      if (finalScoreEl.textContent !== s) finalScoreEl.textContent = s;
      if (fp >= 1) finalTween = null;
    }
  }

  function frame(ts) {
    requestAnimationFrame(frame);
    if (!lastTs) lastTs = ts;
    var dt = Math.min(60, Math.max(0, ts - lastTs));
    lastTs = ts;
    var now = ts;

    if (state !== 'paused') update(dt, now);
    draw(now);
  }

  /* ------------------------------------------------------------------ *
   *  Boot
   * ------------------------------------------------------------------ */

  var lastLayout = { w: 0, h: 0, dpr: 0 };

  function layoutIfNeeded() {
    var rect = wrap.getBoundingClientRect();
    var dpr = Math.min(global.devicePixelRatio || 1, 2.5);
    var w = Math.round(rect.width);
    var h = Math.round(rect.height);
    if (w === lastLayout.w && h === lastLayout.h && dpr === lastLayout.dpr) return;
    lastLayout = { w: w, h: h, dpr: dpr };
    layout();
  }

  function boot() {
    emptyGrid();
    layout();
    lastLayout = { w: Math.round(m.w), h: Math.round(m.h), dpr: m.dpr };

    randomFill();
    var now = performance.now();
    forEachTile(function (t, r, c) {
      t.spin = now + 120 + (r + c) * 17;
    });
    animUntil = now + 820;
    updateHud();

    if (global.ResizeObserver) {
      var ro = new ResizeObserver(function () { layoutIfNeeded(); });
      ro.observe(wrap);
    }
    global.addEventListener('resize', layoutIfNeeded);
    global.addEventListener('orientationchange', function () { setTimeout(layoutIfNeeded, 120); });
    if (global.visualViewport) {
      global.visualViewport.addEventListener('resize', layoutIfNeeded);
    }

    document.addEventListener('visibilitychange', function () {
      if (document.hidden) pause();
    });
    global.addEventListener('blur', function () {
      if (hadInteraction) pause();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && state === 'play') pause();
    });
    global.addEventListener('pointerdown', function () {
      hadInteraction = true;
      audio.unlock();
    }, { passive: true });

    requestAnimationFrame(frame);
  }

  /* ------------------------------------------------------------------ *
   *  Small read-only surface (used for automated checks)
   * ------------------------------------------------------------------ */

  var CC = global.CC || (global.CC = {});
  CC.game = {
    snapshot: function () {
      var colors = [];
      for (var r = 0; r < ROWS; r++) {
        var row = [];
        for (var c = 0; c < COLS; c++) row.push(grid[r][c] ? grid[r][c].color : -1);
        colors.push(row);
      }
      return {
        state: state,
        score: score,
        shown: Math.round(shownScore),
        best: best,
        combo: combo,
        shufflesLeft: shufflesLeft,
        supply: supply,
        animUntil: animUntil,
        selection: selection ? { size: selection.size, cells: selection.cells } : null,
        tiles: countTiles(),
        hasMove: anyMove(),
        hintDone: hintDone,
        needsShuffle: needsShuffle,
        grid: colors
      };
    },
    cellCenter: function (r, c) {
      var rect = canvas.getBoundingClientRect();
      return { x: rect.left + cellCX(c), y: rect.top + cellCY(r) };
    },
    groupSize: function (r, c) { return groupAt(r, c).length; },
    findGroup: function (min) {
      for (var r = 0; r < ROWS; r++) {
        for (var c = 0; c < COLS; c++) {
          if (!grid[r][c]) continue;
          var g = groupAt(r, c);
          if (g.length >= (min || 3)) return { r: r, c: c, size: g.length };
        }
      }
      return null;
    },
    metrics: function () {
      return { w: m.w, h: m.h, side: m.side, bx: m.bx, by: m.by, cell: m.cell, gap: m.gap };
    },
    clickShuffle: function () { doShuffle(); },
    clickAgain: function () { restart(); },
    clickResume: function () { resume(); }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})(window);
