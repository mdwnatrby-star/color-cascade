/* Color Cascade — a 6x6 colour-matching puzzle.
   Single-file engine: layout, logic, animation, input. No network, no assets.
   Everything that talks to YouTube Playables lives in js/playables.js. */
(function (global) {
  'use strict';

  /* ------------------------------------------------------------------ *
   *  Constants
   * ------------------------------------------------------------------ */

  var COLS = 6;
  var ROWS = 6;
  var SHUFFLES = 3;
  var SUPPLY = 132;          // tiles available to feed the board
  var COLOR_SPLIT = 0.6;     // four colours until 40% of the supply is spent
  var MULT_CAP = 6;          // ceiling for the size multiplier
  var FALL_MS = 260;
  var POP_MS = 330;
  var LOCK_MS = 300;         // input is briefly held while tiles settle
  var SHAKE_MS = 340;
  var SAVE_VERSION = 1;
  var IDLE_HINT_MS = 4000;   // quiet time before the board points at a move
  var LOAD_WAIT_MS = 2600;   // longest we hold the loading screen for save data
  var RESCUE_TILES = 30;
  var RESCUE_REWARD_ID = 'color-cascade-rescue-30-tiles';

  /* Each colour also carries a glyph, so the board never relies on hue alone. */
  var PALETTE = [
    { base: '#FF4D6D', light: '#FF8FA1', dark: '#BE1B3A', glyph: 'circle' },
    { base: '#FFA726', light: '#FFC96B', dark: '#CC6A02', glyph: 'triangle' },
    { base: '#1FD98C', light: '#63EEB4', dark: '#07825A', glyph: 'square' },
    { base: '#38A8FF', light: '#7FD0FF', dark: '#1060BE', glyph: 'cross' },
    { base: '#A265FF', light: '#C79BFF', dark: '#5F21C6', glyph: 'hexagon' }
  ];

  var RANKS = [
    { at: 0, name: 'Warming up' },
    { at: 600, name: 'Getting sharp' },
    { at: 1500, name: 'Board reader' },
    { at: 3000, name: 'Cascade expert' },
    { at: 6000, name: 'Cascade master' }
  ];

  /* ------------------------------------------------------------------ *
   *  Save data — cloud inside Playables, localStorage everywhere else.
   *  js/playables.js owns the SDK calls; this side only reads and writes.
   * ------------------------------------------------------------------ */

  var platform = (global.CC && global.CC.platform) ? global.CC.platform : null;

  function readBest(save) {
    var n = save && typeof save.best === 'number' ? save.best : NaN;
    if (!isFinite(n) || n < 0) return 0;
    return Math.min(1e9, Math.floor(n));
  }

  function persist() {
    if (!platform) return Promise.resolve(false);
    return platform.save({ v: SAVE_VERSION, best: best });
  }

  function fmt(n) {
    var s = String(Math.round(n));
    return s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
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
  var supplyEl = document.getElementById('supply');
  var supplyValueEl = document.getElementById('supplyValue');
  var supplyFillEl = document.getElementById('supplyFill');
  var supplyTrackEl = document.getElementById('supplyTrack');
  var multEl = document.getElementById('multChip');
  var bootEl = document.getElementById('boot');
  var pauseOverlay = document.getElementById('overlayPause');
  var pauseNoteEl = document.getElementById('pauseNote');
  var resumeBtn = document.getElementById('resumeBtn');
  var overOverlay = document.getElementById('overlayOver');
  var finalScoreEl = document.getElementById('finalScore');
  var finalBestEl = document.getElementById('finalBest');
  var bestLabelEl = document.getElementById('bestLabel');
  var statBiggestEl = document.getElementById('statBiggest');
  var statChainEl = document.getElementById('statChain');
  var statTilesEl = document.getElementById('statTiles');
  var rankNameEl = document.getElementById('rankName');
  var rankNextEl = document.getElementById('rankNext');
  var newBestBadge = document.getElementById('newBestBadge');
  var againBtn = document.getElementById('againBtn');
  var overTitleEl = document.getElementById('overTitle');
  var liveEl = document.getElementById('live');
  var rescueOverlay = document.getElementById('overlayRescue');
  var rescueBtn = document.getElementById('rescueBtn');
  var rescueSkip = document.getElementById('rescueSkip');
  var rescueNoteEl = document.getElementById('rescueNote');

  var audio = (global.CC && global.CC.audio) ? global.CC.audio : {
    unlock: function () {}, clear: function () {}, invalid: function () {},
    shuffle: function () {}, over: function () {}, click: function () {},
    setEnabled: function () {}, isEnabled: function () { return false; },
    suspend: function () {}, resume: function () {}
  };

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
  var best = 0;
  var bestAtStart = 0;

  /* The multiplier climbs only while clears keep getting at least as big as
     the one before, so every tap asks a question: take the 3 now, or hold
     the group and try for a 4. */
  var multiplier = 1;
  var shownMult = -1;
  var shownPenalty = null;
  var penaltyNext = false;   // the clear after a reset scores at half
  var lastSize = 0;
  var bestMultiplier = 1;
  var biggestGroup = 0;
  var tilesCleared = 0;

  var shufflesLeft = SHUFFLES;
  var supply = SUPPLY;
  var supplyMax = SUPPLY;
  var rescueUsed = false;
  var runsFinished = 0;
  var rings = [];
  var lastEndCheck = 0;

  var state = 'play';         // play | paused | over
  var animUntil = 0;
  var pendingEndAt = 0;
  var pausedAt = 0;
  var hintDone = false;
  var needsShuffle = false;
  var boardFlash = { t0: -1e9, mag: 0 };
  var finalTween = null;
  var idleSince = 0;
  var hinted = false;         // the idle hint has already fired for this board
  var teach = null;           // the group we are pointing at
  var frozen = false;         // the whole game is halted (pause)
  var sdkPaused = false;      // YouTube paused us: only YouTube may resume
  var readyPending = false;
  var hasHover = false;
  try { hasHover = global.matchMedia('(hover: hover) and (pointer: fine)').matches; } catch (e) { hasHover = false; }

  var reduceMotion = false;
  try { reduceMotion = global.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { reduceMotion = false; }

  /* ------------------------------------------------------------------ *
   *  Layout metrics
   * ------------------------------------------------------------------ */

  var m = {
    w: 0, h: 0, dpr: 1,
    side: 0, bx: 0, by: 0,
    pad: 0, gap: 0, cell: 0, radius: 0, shadowPad: 0
  };

  var sprites = [];
  var glows = [];
  var glowFull = 0;
  var boardSprite = null;
  var backdropSprite = null;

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
      g.strokeStyle = 'rgba(255, 255, 255, 0.18)';
      g.lineWidth = Math.max(1, size * 0.016);
      g.stroke();
      g.restore();

      drawGlyph(g, col.glyph, pad + size * 0.5, pad + size * 0.5, size * 0.42);

      sprites.push(cv);
    }

    /* Selection halo, baked once per resize. It used to be a per-frame
       ctx.shadowBlur on every selected tile, which cost 8-17 ms a frame on a
       throttled mid-range phone; one blit is a fraction of that. */
    glows = [];
    var gp = size * 0.26;
    glowFull = size + gp * 2;
    for (var j = 0; j < PALETTE.length; j++) {
      var gc = document.createElement('canvas');
      gc.width = Math.max(1, Math.ceil(glowFull * dpr));
      gc.height = Math.max(1, Math.ceil(glowFull * dpr));
      var gg = gc.getContext('2d');
      gg.setTransform(dpr, 0, 0, dpr, 0, 0);
      var mid = glowFull * 0.5;
      var halo = gg.createRadialGradient(mid, mid, size * 0.42, mid, mid, glowFull * 0.5);
      halo.addColorStop(0, PALETTE[j].light);
      halo.addColorStop(0.5, PALETTE[j].base);
      halo.addColorStop(1, 'rgba(0, 0, 0, 0)');
      gg.fillStyle = halo;
      gg.beginPath();
      gg.arc(mid, mid, glowFull * 0.5, 0, Math.PI * 2);
      gg.fill();
      glows.push(gc);
    }

    buildBoardSprite();
  }

  /* A glyph per colour so the board still reads with no colour vision. */
  function drawGlyph(g, name, cx, cy, size) {
    var r = size * 0.5;
    g.save();
    g.translate(cx, cy);
    g.beginPath();
    if (name === 'circle') {
      g.arc(0, 0, r, 0, Math.PI * 2);
    } else if (name === 'triangle') {
      g.moveTo(0, -r * 1.05);
      g.lineTo(r * 1.02, r * 0.78);
      g.lineTo(-r * 1.02, r * 0.78);
      g.closePath();
    } else if (name === 'square') {
      g.rect(-r * 0.86, -r * 0.86, r * 1.72, r * 1.72);
    } else if (name === 'cross') {
      var a = r * 0.38;
      var b = r * 1.02;
      g.moveTo(-a, -b);
      g.lineTo(a, -b);
      g.lineTo(a, -a);
      g.lineTo(b, -a);
      g.lineTo(b, a);
      g.lineTo(a, a);
      g.lineTo(a, b);
      g.lineTo(-a, b);
      g.lineTo(-a, a);
      g.lineTo(-b, a);
      g.lineTo(-b, -a);
      g.lineTo(-a, -a);
      g.closePath();
    } else {
      for (var i = 0; i < 6; i++) {
        var ang = -Math.PI / 2 + (i * Math.PI) / 3;
        var px = Math.cos(ang) * r;
        var py = Math.sin(ang) * r;
        if (i === 0) g.moveTo(px, py); else g.lineTo(px, py);
      }
      g.closePath();
    }
    g.fillStyle = 'rgba(255, 255, 255, 0.9)';
    g.fill();
    g.lineWidth = Math.max(1, size * 0.055);
    g.strokeStyle = 'rgba(6, 10, 22, 0.42)';
    g.stroke();
    g.restore();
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

    var shadow = side * 0.075;

    m.side = side;
    m.bx = (w - side) * 0.5;
    /* bias the board up: on a tall phone the hint should not float in a void */
    m.by = Math.max(shadow, (h - side) * 0.35);

    /* a short, wide viewport (phone in landscape) has no room to spare, so the
       board trades padding for tile size and keeps every tile touchable */
    var tight = h < 520 && w / h > 1.4;
    m.pad = side * (tight ? 0.022 : 0.03);
    m.gap = side * (tight ? 0.008 : 0.0145);
    m.cell = (side - m.pad * 2 - m.gap * (COLS - 1)) / COLS;
    m.radius = m.cell * 0.245;
    m.shadowPad = m.cell * 0.34;

    buildSprites();
    buildBackdrop();

    /* keep the HUD and the supply meter aligned with the board, not the viewport */
    var frame = Math.max(200, Math.round(Math.min(w - 4, side + Math.min(28, side * 0.06))));
    hud.style.width = frame + 'px';
    supplyEl.style.width = frame + 'px';
    document.documentElement.style.setProperty('--frame', frame + 'px');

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

  /* Four colours while the supply is plentiful, five once 40% of it is gone:
     the board tightens exactly as the run's clock runs down. */
  function colorCount() {
    return supply > SUPPLY * COLOR_SPLIT ? 4 : PALETTE.length;
  }

  /* Optional reproducible board generator. `?seed=N` is only ever added by the
     test harness; with no query string every draw comes from Math.random, so
     normal play is byte-for-byte unchanged. */
  var rngState = 0;
  var rngSeeded = false;

  (function initRng() {
    try {
      var m = /[?&]seed=(\d+)/.exec(global.location.search || '');
      if (m) {
        rngState = (parseInt(m[1], 10) >>> 0) || 1;
        rngSeeded = true;
      }
    } catch (e) {
      rngSeeded = false;
    }
  })();

  function rand() {
    if (!rngSeeded) return Math.random();
    var x = rngState;
    x ^= x << 13; x >>>= 0;
    x ^= x >> 17;
    x ^= x << 5; x >>>= 0;
    rngState = x;
    return x / 4294967296;
  }

  function randomColor() {
    return Math.floor(rand() * colorCount());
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

  /* The invariant, in one place: a board the player can act on always has a
     move. Every path that builds a board calls this before the next frame. */
  function ensurePlayable() {
    if (anyMove()) return true;
    forceMove();
    if (!anyMove()) { doShuffle(); }
    return anyMove();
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
          grid[r][c] = newTile(randomColor());
        }
      }
      guard++;
    } while (!anyMove() && guard < 80);
    ensurePlayable();
    plantOpeningGroup();
  }

  /* The first tap should always land: carve one big group into a fresh board
     and point at it until the player makes their first clear. */
  function plantOpeningGroup() {
    var want = rand() < 0.5 ? 5 : 6;
    var color = Math.floor(rand() * colorCount());

    for (var attempt = 0; attempt < 60; attempt++) {
      var horizontal = rand() < 0.5;
      var len = Math.min(want, horizontal ? COLS : ROWS);
      var maxR = horizontal ? ROWS - 1 : ROWS - len;
      var maxC = horizontal ? COLS - len : COLS - 1;
      var r0 = Math.floor(rand() * (maxR + 1));
      var c0 = Math.floor(rand() * (maxC + 1));
      for (var i = 0; i < len; i++) {
        var rr = horizontal ? r0 : r0 + i;
        var cc = horizontal ? c0 + i : c0;
        grid[rr][cc].color = color;
      }
      var cells = groupAt(r0, c0);
      if (cells.length >= want - 1) {
        teach = makeSelection({ r: r0, c: c0 });
        return;
      }
    }
    /* could not plant the shape we wanted: fall back to any real group */
    forceMove();
    var fallback = largestGroup();
    teach = fallback && fallback.size >= 3 ? fallback : null;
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
    if (reduceMotion) return;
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
    if (reduceMotion) return;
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

  function tapRing(x, y, now) {
    rings.push({ x: x, y: y, t0: now, dur: 320 });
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
    if (supply <= 0) return now;
    var step = m.cell + m.gap;
    var fresh = [];
    var latest = now;

    var freshCells = [];

    for (var c = 0; c < COLS; c++) {
      var empties = 0;
      for (var r = 0; r < ROWS; r++) if (!grid[r][c]) empties++;
      if (!empties) continue;

      var idx = 0;
      for (var row = 0; row < ROWS; row++) {
        if (grid[row][c]) continue;
        if (supply <= 0) break;
        var t = newTile(randomColor());
        grid[row][c] = t;
        fresh.push(t);
        freshCells.push({ r: row, c: c });
        supply--;
        t.oy = -(step * (empties - idx) + step * 0.6);
        t.ox = 0;
        t.t0 = now + idx * 26;
        t.dur = FALL_MS + 110;
        if (t.t0 + t.dur > latest) latest = t.t0 + t.dur;
        idx++;
      }
    }

    /* a refill must never hand the player a dead board */
    var guard = 0;
    while (fresh.length && !anyMove() && guard < 60) {
      fresh[Math.floor(rand() * fresh.length)].color = randomColor();
      guard++;
    }
    if (fresh.length && !anyMove()) forceMove();

    /* A light ladder bias: now and then one refilled tile joins a group that is
       already as big as the last clear, so the next step up is reachable. One
       tile at most, and most refills are left exactly as they were - it should
       read as a board that sometimes offers the move, not one that hands it over. */
    if (lastSize > 0 && freshCells.length && rand() > 0.4) {
      for (var fi = 0; fi < freshCells.length; fi++) {
        var fc = freshCells[fi];
        var nb = [[fc.r - 1, fc.c], [fc.r + 1, fc.c], [fc.r, fc.c - 1], [fc.r, fc.c + 1]];
        for (var ni = 0; ni < 4; ni++) {
          var nr = nb[ni][0];
          var nc = nb[ni][1];
          if (!inside(nr, nc) || !grid[nr][nc]) continue;
          var ng = groupAt(nr, nc);
          if (ng.length >= lastSize && grid[nr][nc].color !== grid[fc.r][fc.c].color) {
            grid[fc.r][fc.c].color = grid[nr][nc].color;
            return latest;
          }
        }
      }
    }

    return latest;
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

  function previewScore(size) {
    var mult = (lastSize > 0 && size > lastSize) ? Math.min(MULT_CAP, multiplier + 1) : 1;
    var points = size * (size - 1) * mult;
    var halved = penaltyNext;
    if (halved) points = Math.max(1, Math.round(points * 0.5));
    return { points: points, mult: mult, halved: halved };
  }

  function commit(sel, now) {
    var cells = sel.cells;
    var n = cells.length;
    var color = sel.color;

    var grew = lastSize > 0 && n > lastSize;
    var reset = lastSize > 0 && !grew;

    /* One function decides what a clear is worth, so the pill the player sees
       before the tap and the points they get can never disagree. */
    var pv = previewScore(n);
    multiplier = pv.mult;
    var gained = pv.points;
    var halved = pv.halved;
    penaltyNext = reset;

    lastSize = n;
    if (multiplier > bestMultiplier) bestMultiplier = multiplier;
    if (n > biggestGroup) biggestGroup = n;
    tilesCleared += n;

    score += gained;
    scoreTween = { from: shownScore, to: score, t0: now, dur: 280 + Math.min(420, gained * 3) };
    punch = 1;

    if (score > best) best = score;

    teach = null;
    idleSince = now;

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
      halved ? '\u00bd points' : (multiplier > 1 ? '\u00d7' + multiplier : ''),
      PALETTE[color] ? PALETTE[color].light : '#fff',
      now, n >= 5 ? 1.18 : 1
    );

    if (n >= 5) {
      boardFlash.t0 = now;
      boardFlash.mag = Math.min(3.2, (n - 4) * 0.9);
    }

    audio.clear(n, multiplier);

    applyGravity(now);
    var refillEnd = refillBoard(now);
    /* input reopens when the last falling tile actually lands */
    animUntil = Math.max(now + 140, refillEnd);

    if (!hintDone) {
      hintDone = true;
      hintEl.classList.add('gone');
    }

    checkEnd(now);
    updateHud();

    announce('Cleared ' + n + (halved ? ', halved' : '') + '. Plus ' + gained + '. Score ' + score +
             (multiplier > 1 ? '. Multiplier ' + multiplier : '') +
             '. ' + Math.max(0, supply) + ' tiles left.');
  }

  /* The supply is the clock. When it is empty the board drains, and the run
     ends as soon as nothing is left to clear — whatever shuffles remain.
     Fewer than three tiles can never be cleared, so that ends it too. */
  function checkEnd(now) {
    if (state !== 'play' || pendingEndAt) return;
    if (countTiles() < 3) { pendingEndAt = now + 700; return; }
    if (!anyMove()) {
      if (supply <= 0 && !rescueUsed && countTiles() >= 3) { offerRescue(now); return; }
      if (supply <= 0 || shufflesLeft <= 0) { pendingEndAt = now + 700; return; }
      setNeedsShuffle(true);
    }
  }

  /* ------------------------------------------------------------------ *
   *  One rescue per run
   * ------------------------------------------------------------------ */

  function offerRescue(now) {
    if (state !== 'play') return;
    rescueUsed = true;            // spent on the offer, not on the reward
    state = 'rescue';
    selection = null;
    armed = false;
    hover = null;
    pendingEndAt = 0;
    rescueOverlay.hidden = false;
    rescueNoteEl.textContent = '';
    rescueBtn.disabled = false;
    freeze();
    announce('Out of tiles. Thirty more tiles are available once this run.');
    try { rescueBtn.focus({ preventScroll: true }); } catch (e) {}
  }

  function acceptRescue() {
    if (state !== 'rescue') return;
    rescueBtn.disabled = true;
    var now = performance.now();
    var ad = (platform && typeof platform.requestRewardedAd === 'function')
      ? platform.requestRewardedAd(RESCUE_REWARD_ID)
      : Promise.resolve(false);

    ad.then(function (earned) {
      if (state !== 'rescue') return;
      if (!earned) {
        rescueNoteEl.textContent = 'No ad available right now.';
        global.setTimeout(function () { if (state === 'rescue') declineRescue(); }, 900);
        return;
      }
      supply += RESCUE_TILES;
      supplyMax = Math.max(supplyMax, supply);
      supplyEl.classList.add('refilled');
      global.setTimeout(function () { supplyEl.classList.remove('refilled'); }, 600);
      rescueOverlay.hidden = true;
      state = 'play';
      thaw();
      idleSince = now;
      var end = refillBoard(now);
      ensurePlayable();
      animUntil = Math.max(now + 140, end);
      updateHud();
      announce('Thirty more tiles. ' + Math.max(0, supply) + ' tiles left.');
    }, function () {
      if (state !== 'rescue') return;
      declineRescue();
    });
  }

  function declineRescue() {
    if (state !== 'rescue') return;
    rescueOverlay.hidden = true;
    state = 'play';
    thaw();
    endGame(performance.now());
  }

  /* ------------------------------------------------------------------ *
   *  Shuffle
   * ------------------------------------------------------------------ */

  function shuffleArray(a) {
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rand() * (i + 1));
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
      checkEnd(now);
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

    /* the run's clock, in numbers */
    var left = Math.max(0, supply);
    var leftText = String(left);
    if (supplyValueEl.textContent !== leftText) supplyValueEl.textContent = leftText;
    if (supplyTrackEl.getAttribute('aria-valuenow') !== leftText) {
      supplyTrackEl.setAttribute('aria-valuenow', leftText);
    }
    var pct = Math.max(0, Math.min(100, (left / Math.max(SUPPLY, supplyMax)) * 100));
    var w = pct.toFixed(1) + '%';
    if (supplyFillEl.style.width !== w) supplyFillEl.style.width = w;
    var low = pct < 25;
    if (supplyEl.classList.contains('low') !== low) supplyEl.classList.toggle('low', low);

    if (shownMult !== multiplier || shownPenalty !== penaltyNext) {
      shownMult = multiplier;
      shownPenalty = penaltyNext;
      multEl.textContent = penaltyNext ? 'half next' : ('\u00d7' + multiplier);
      multEl.setAttribute('data-on', multiplier > 1 ? 'true' : 'false');
      multEl.setAttribute('data-half', penaltyNext ? 'true' : 'false');
      multEl.classList.add('bump');
      global.setTimeout(function () { multEl.classList.remove('bump'); }, 190);
    }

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
    idleSince += d;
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

  /* ------------------------------------------------------------------ *
   *  Pause / resume
   *
   *  Inside Playables, pause and resume arrive only from the SDK callbacks:
   *  the web Page Visibility API and window blur are not allowed there.
   *  A pause that YouTube asked for is never undone by the game itself —
   *  only ytgame.system.onResume does that — so the dialog shows no Resume
   *  button in that case.
   * ------------------------------------------------------------------ */

  function freeze() {
    if (frozen) return;
    frozen = true;
    pausedAt = performance.now();
    stopLoop();
    audio.suspend();
  }

  function thaw() {
    if (!frozen) return;
    frozen = false;
    shiftTime(performance.now() - pausedAt);
    lastTs = performance.now();
    audio.resume();
    startLoop();
    if (readyPending) { readyPending = false; signalReady(); }
  }

  function pauseGame(reason) {
    if (reason === 'sdk') sdkPaused = true;
    if (state === 'rescue') { freeze(); return; }   // the rescue card already holds the game
    if (state === 'play') {
      state = 'paused';
      selection = null;
      armed = false;
      activePointer = null;
      hover = null;
      pauseOverlay.setAttribute('data-reason', reason === 'sdk' ? 'sdk' : 'user');
      pauseNoteEl.textContent = reason === 'sdk'
        ? 'Play resumes when you come back to the game.'
        : 'Take your time. Your board is safe.';
      pauseOverlay.hidden = false;
      announce('Paused');
      if (reason !== 'sdk') {
        try { resumeBtn.focus({ preventScroll: true }); } catch (e) { try { resumeBtn.focus(); } catch (e2) {} }
      }
    }
    freeze();
    persist();                       // save progress when paused
  }

  function resumeGame(reason) {
    if (reason === 'sdk') sdkPaused = false;
    if (state === 'rescue') return;  // the rescue card decides when play continues
    if (sdkPaused) return;           // YouTube still holds the pause
    if (state === 'paused') {
      state = 'play';
      pauseOverlay.hidden = true;
    }
    thaw();
    lastTs = performance.now();
    if (reason !== 'sdk') audio.click();
  }

  /* ------------------------------------------------------------------ *
   *  End of run / restart
   * ------------------------------------------------------------------ */

  function rankFor(value) {
    var rank = RANKS[0];
    for (var i = 0; i < RANKS.length; i++) if (value >= RANKS[i].at) rank = RANKS[i];
    return rank;
  }

  function nextRank(value) {
    for (var i = 0; i < RANKS.length; i++) if (RANKS[i].at > value) return RANKS[i];
    return null;
  }

  function endGame(now) {
    if (state !== 'play') return;
    state = 'over';
    runsFinished++;
    pendingEndAt = 0;
    selection = null;
    hover = null;
    teach = null;
    armed = false;

    var isBest = score > bestAtStart;
    if (score > best) best = score;

    finalScoreEl.textContent = '0';
    finalTween = { from: 0, to: score, t0: now + 120, dur: Math.min(1150, 520 + score * 0.02) };
    newBestBadge.hidden = !isBest;
    overTitleEl.textContent = supply <= 0 ? 'Out of tiles' : 'No moves left';

    /* how far off the best this run landed, instead of a number that repeats */
    bestLabelEl.textContent = isBest ? 'Best' : 'To beat';
    finalBestEl.textContent = isBest ? String(best) : String(Math.max(1, best - score));

    statBiggestEl.textContent = String(biggestGroup);
    statChainEl.textContent = '\u00d7' + bestMultiplier;
    statTilesEl.textContent = String(tilesCleared);

    var rank = rankFor(score);
    var next = nextRank(score);
    rankNameEl.textContent = rank.name;
    rankNextEl.textContent = next ? fmt(next.at - score) + ' more for ' + next.name : 'Top rank reached';

    overOverlay.hidden = false;

    audio.over(isBest);

    announce('Game over. Score ' + score + '. ' + (isBest ? 'New best.' : 'Best ' + best + '.'));
    try { againBtn.focus({ preventScroll: true }); } catch (e) { try { againBtn.focus(); } catch (e2) {} }

    /* The saved best and the score sent to YouTube stay identical. */
    persist().then(function () {
      if (platform && best > 0) platform.sendScore(best);
    });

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
    multiplier = 1;
    lastSize = 0;
    penaltyNext = false;
    bestMultiplier = 1;
    biggestGroup = 0;
    tilesCleared = 0;
    shufflesLeft = SHUFFLES;
    supply = SUPPLY;
    supplyMax = SUPPLY;
    rescueUsed = false;
    rings.length = 0;
    clearing.length = 0;
    particles.length = 0;
    floaters.length = 0;
    selection = null;
    armed = false;
    activePointer = null;
    pendingEndAt = 0;
    bestAtStart = best;
    setNeedsShuffle(false);

    /* onboarding starts over with the board */
    hintDone = false;
    hinted = false;
    teach = null;
    hintEl.textContent = 'Tap a group of 3 or more to clear it';
    hintEl.classList.remove('warn');
    hintEl.classList.remove('gone');

    var now = performance.now();
    idleSince = now;
    pendingTap = null;
    animUntil = now + 140;
    randomFill();
    forEachTile(function (t, r, c) {
      if (!reduceMotion) t.spin = now + (r + c) * 16;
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

  function largestGroup() {
    var bestCells = null;
    for (var r = 0; r < ROWS; r++) {
      for (var c = 0; c < COLS; c++) {
        if (!grid[r][c]) continue;
        var g = groupAt(r, c);
        if (g.length >= 3 && (!bestCells || g.length > bestCells.length)) bestCells = g;
      }
    }
    if (!bestCells) return null;
    var cx = 0;
    var cy = 0;
    for (var i = 0; i < bestCells.length; i++) {
      cx += cellCX(bestCells[i].c);
      cy += cellCY(bestCells[i].r);
    }
    return {
      cells: bestCells,
      color: grid[bestCells[0].r][bestCells[0].c].color,
      size: bestCells.length,
      cx: cx / bestCells.length,
      cy: cy / bestCells.length
    };
  }

  /* A tapped pair can never clear: say what a clear needs and point at a real one. */
  function nudge(now) {
    idleSince = now;
    hinted = false;
    if (!hintDone) {
      hintEl.textContent = 'Groups of 3 or more \u2014 try the highlighted one';
      hintEl.classList.add('warn');
      hintEl.classList.remove('gone');
    }
    if (!teach) teach = largestGroup();
  }

  /* ------------------------------------------------------------------ *
   *  Applying a tap
   * ------------------------------------------------------------------ */

  var pendingTap = null;      // a tap that landed while the board was settling
  var lastHit = null;         // last cell the finger was over inside the group

  function applyTap(r, c, now) {
    if (state !== 'play' || !inside(r, c) || !grid[r][c]) return;
    var sel = makeSelection({ r: r, c: c });
    if (!sel) return;
    if (sel.size >= 3) {
      commit(sel, now);
    } else {
      shakeSelection(sel, now);
      nudge(now);
    }
  }

  canvas.addEventListener('pointerdown', function (e) {
    if (state !== 'play') return;
    if (e.button > 0) return;
    audio.unlock();
    idleSince = performance.now();
    if (activePointer !== null) return;

    var hit = pick(e.clientX, e.clientY);
    if (!hit) {
      if (state === 'play') tapRing(e.clientX, e.clientY, performance.now());
      return;
    }
    e.preventDefault();

    activePointer = e.pointerId;
    lastHit = hit;
    try { canvas.setPointerCapture(e.pointerId); } catch (err) {}

    /* too early to act on, but never thrown away: it is applied the moment
       the board settles */
    if (performance.now() < animUntil) { pendingTap = hit; return; }

    var sel = makeSelection(hit);
    if (!sel) return;
    selection = sel;
    armed = true;
  }, { passive: false });

  canvas.addEventListener('pointermove', function (e) {
    if (e.pointerId === activePointer) {
      if (!armed) return;
      var hit = pick(e.clientX, e.clientY);
      if (hit && inSelection(hit)) {
        lastHit = hit;
      } else if (hit) {
        /* only leaving the group cancels: sliding through the hairline gap
           between two tiles of the group must not */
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

    if (state !== 'play') return;
    if (!hit) hit = lastHit;          // released inside the gap between tiles
    if (!hit || !inCells(sel, hit)) return;

    var now = performance.now();
    if (now < animUntil) { pendingTap = { r: sel.cells[0].r, c: sel.cells[0].c }; return; }

    if (sel.size >= 3) {
      commit(sel, now);
    } else {
      shakeSelection(sel, now);
      nudge(now);
    }
  }, { passive: true });

  canvas.addEventListener('pointercancel', function (e) {
    if (e.pointerId !== activePointer) return;
    activePointer = null;
    armed = false;
    selection = null;
  });

  /* ------------------------------------------------------------------ *
   *  Keyboard play
   * ------------------------------------------------------------------ */

  var COLOR_NAMES = ['red', 'orange', 'green', 'blue', 'purple'];
  var focusCell = null;

  function announce(text) {
    if (!liveEl) return;
    liveEl.textContent = text;
  }

  function cellLabel(r, c) {
    var t = grid[r] ? grid[r][c] : null;
    if (!t) return 'row ' + (r + 1) + ', column ' + (c + 1) + ', empty';
    return 'row ' + (r + 1) + ', column ' + (c + 1) + ', ' + (COLOR_NAMES[t.color] || 'tile') +
      ', group of ' + groupAt(r, c).length;
  }

  function setFocusCell(r, c, speak) {
    focusCell = { r: r, c: c };
    var label = cellLabel(r, c);
    canvas.setAttribute('aria-label',
      'Color Cascade board. ' + label + '. Arrow keys move, Enter or Space clears the group.');
    if (speak) announce(label);
  }

  canvas.addEventListener('focus', function () {
    if (focusCell) return;
    var g = largestGroup();
    setFocusCell(g ? g.cells[0].r : 0, g ? g.cells[0].c : 0, true);
  });

  canvas.addEventListener('blur', function () { focusCell = null; });

  canvas.addEventListener('keydown', function (e) {
    var k = e.key;
    var dr = 0;
    var dc = 0;

    if (k === 'ArrowUp' || k === 'Up') dr = -1;
    else if (k === 'ArrowDown' || k === 'Down') dr = 1;
    else if (k === 'ArrowLeft' || k === 'Left') dc = -1;
    else if (k === 'ArrowRight' || k === 'Right') dc = 1;
    else if (k === 'Enter' || k === ' ' || k === 'Spacebar') {
      e.preventDefault();
      if (state !== 'play') return;
      if (!focusCell) setFocusCell(0, 0, false);
      var now = performance.now();
      if (now < animUntil) {
        pendingTap = { r: focusCell.r, c: focusCell.c };
        announce('Queued');
        return;
      }
      applyTap(focusCell.r, focusCell.c, now);
      if (focusCell) setFocusCell(focusCell.r, focusCell.c, false);
      return;
    } else {
      return;
    }

    e.preventDefault();
    if (!focusCell) { setFocusCell(0, 0, true); return; }
    setFocusCell(
      Math.max(0, Math.min(ROWS - 1, focusCell.r + dr)),
      Math.max(0, Math.min(COLS - 1, focusCell.c + dc)),
      true
    );
  });

  canvas.addEventListener('contextmenu', function (e) { e.preventDefault(); });

  shuffleBtn.addEventListener('click', function () { doShuffle(); });
  againBtn.addEventListener('click', function () {
    if (runsFinished >= 2 && platform && typeof platform.requestInterstitialAd === 'function') {
      platform.requestInterstitialAd();       // fire and forget: never blocks the restart
    }
    restart();
  });
  resumeBtn.addEventListener('click', function () { resumeGame('user'); });
  rescueBtn.addEventListener('click', function () { acceptRescue(); });
  rescueSkip.addEventListener('click', function () { declineRescue(); });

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
    if (glowAmt > 0 && glows[idx]) {
      ctx.globalAlpha = alpha * clamp01(glowAmt) * 0.34;
      ctx.drawImage(glows[idx], -glowFull * 0.5, -glowFull * 0.5, glowFull, glowFull);
      ctx.globalAlpha = alpha;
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

  /* The vignette and the spotlight only change on resize, so they are baked
     into one offscreen sprite: one blit per frame instead of two full-canvas
     gradient rasterisations, and the fade reaches zero at the canvas edge so
     no rectangular seam shows against the page. */
  function buildBackdrop() {
    var dpr = m.dpr;
    var cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.ceil(m.w * dpr));
    cv.height = Math.max(1, Math.ceil(m.h * dpr));
    var g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);

    var cx = m.w * 0.5;
    var cy = m.h * 0.48;
    var far = Math.sqrt(cx * cx + cy * cy);
    var v = g.createRadialGradient(cx, cy, Math.min(m.w, m.h) * 0.25, cx, cy, far);
    v.addColorStop(0, 'rgba(3, 5, 12, 0)');
    v.addColorStop(0.72, 'rgba(3, 5, 12, 0.16)');
    v.addColorStop(1, 'rgba(3, 5, 12, 0)');
    g.fillStyle = v;
    g.fillRect(0, 0, m.w, m.h);

    var scx = m.bx + m.side * 0.5;
    var scy = m.by + m.side * 0.5;
    var s = g.createRadialGradient(scx, scy, m.side * 0.2, scx, scy, m.side * 1.0);
    s.addColorStop(0, 'rgba(120, 145, 255, 0.17)');
    s.addColorStop(0.5, 'rgba(98, 118, 225, 0.085)');
    s.addColorStop(1, 'rgba(60, 70, 160, 0)');
    g.fillStyle = s;
    g.fillRect(0, 0, m.w, m.h);

    backdropSprite = cv;
  }

  function drawVignetteBackground() {
    if (backdropSprite) ctx.drawImage(backdropSprite, 0, 0, m.w, m.h);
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
      /* Only the group under the finger is marked: a glow and a lift, no
         full-board dim, which used to make every tile's rim read as selected. */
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
      var ringAlpha = strong ? (0.55 + 0.35 * pulse) : (sel === teach ? (0.34 + 0.34 * pulse) : 0.24);
      ctx.strokeStyle = 'rgba(255, 255, 255, ' + ringAlpha.toFixed(3) + ')';
      ctx.lineWidth = Math.max(1.4, m.cell * (strong ? 0.036 : (sel === teach ? 0.032 : 0.026)));
      ctx.stroke();
    }

    if (sel.size < 3) return;

    /* the pill the player reads before letting go: exact points, size, multiplier */
    var pv = previewScore(sel.size);
    var line1 = '+' + pv.points;
    var line2 = sel.size + ' tiles' +
      (pv.halved ? ', half points' : (pv.mult > 1 ? '  \u00d7' + pv.mult : ''));
    var fs = Math.max(11, m.cell * 0.34);
    var fs2 = Math.max(9, m.cell * 0.2);
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '800 ' + fs.toFixed(1) + 'px ' + FONT;
    var w1 = ctx.measureText(line1).width;
    ctx.font = '600 ' + fs2.toFixed(1) + 'px ' + FONT;
    var w2 = ctx.measureText(line2).width;
    var pw = Math.max(w1, w2) + fs * 1.1;
    var ph = fs * 2.5;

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
      py = cellY(maxRow) + m.cell + m.gap * 0.55 + ph * 0.5;
    }
    /* never let the pill be cut by the board edge */
    py = Math.max(m.by + ph * 0.5 + 6, Math.min(m.by + m.side - ph * 0.5 - 6, py));
    px = Math.max(m.bx + pw * 0.5 + 6, Math.min(m.bx + m.side - pw * 0.5 - 6, px));

    /* fully opaque, so no tile colour can show through the number */
    ctx.globalAlpha = 1;
    /* opaque card, separated from the tiles by a dark edge instead of a
       per-frame shadow blur (the blur cost ~2 ms a frame on a throttled phone
       and the board behind it is already dark) */
    roundRectPath(ctx, px - pw * 0.5 - 1.5, py - ph * 0.5 - 1.5, pw + 3, ph + 3, Math.min(ph * 0.5, 18) + 1.5);
    ctx.fillStyle = 'rgba(2, 4, 10, 0.92)';
    ctx.fill();
    roundRectPath(ctx, px - pw * 0.5, py - ph * 0.5, pw, ph, Math.min(ph * 0.5, 18));
    ctx.fillStyle = strong ? '#0a0e1b' : '#0d1222';
    ctx.fill();
    roundRectPath(ctx, px - pw * 0.5, py - ph * 0.5, pw, ph, Math.min(ph * 0.5, 18));
    ctx.strokeStyle = strong ? 'rgba(255, 255, 255, 0.62)' : 'rgba(255, 255, 255, 0.34)';
    ctx.lineWidth = strong ? 2 : 1.5;
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    ctx.font = '800 ' + fs.toFixed(1) + 'px ' + FONT;
    ctx.fillText(line1, px, py - fs * 0.32);
    ctx.fillStyle = strong ? 'rgba(255, 255, 255, 0.86)' : 'rgba(255, 255, 255, 0.66)';
    ctx.font = '600 ' + fs2.toFixed(1) + 'px ' + FONT;
    ctx.fillText(line2, px, py + fs * 0.62);
    ctx.restore();
  }

  function drawRings(now) {
    if (!rings.length) return;
    var rect = canvas.getBoundingClientRect();
    for (var i = rings.length - 1; i >= 0; i--) {
      var r = rings[i];
      var p = (now - r.t0) / r.dur;
      if (p >= 1) { rings.splice(i, 1); continue; }
      if (p < 0) continue;
      ctx.save();
      ctx.globalAlpha = (1 - p) * 0.7;
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.lineWidth = Math.max(1.5, m.cell * 0.05);
      ctx.beginPath();
      ctx.arc(r.x - rect.left, r.y - rect.top, m.cell * (0.2 + 0.9 * p), 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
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

  function drawFocusRing(now, cell) {
    var pulse = 0.55 + 0.45 * Math.sin(now * 0.006);
    var x = cellX(cell.c);
    var y = cellY(cell.r);
    ctx.save();
    roundRectPath(ctx, x - 1, y - 1, m.cell + 2, m.cell + 2, m.radius);
    ctx.strokeStyle = 'rgba(255, 255, 255, ' + (0.45 + 0.4 * pulse).toFixed(3) + ')';
    ctx.lineWidth = Math.max(2, m.cell * 0.055);
    ctx.stroke();
    ctx.restore();

    var g = groupAt(cell.r, cell.c);
    if (g.length >= 3) {
      var sel = makeSelection({ r: cell.r, c: cell.c });
      if (sel) drawSelection(now, sel, false);
    }
  }

  function draw(now) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(m.dpr, 0, 0, m.dpr, 0, 0);

    /* impact shake on big clears */
    var flashP = (now - boardFlash.t0) / 420;
    if (flashP >= 0 && flashP < 1 && !reduceMotion) {
      var amp = boardFlash.mag * m.cell * 0.06 * Math.pow(1 - flashP, 2);
      ctx.translate(Math.sin(flashP * 46) * amp, Math.cos(flashP * 37) * amp * 0.6);
    }

    drawVignetteBackground();
    drawBoardPanel();

    ctx.save();
    roundRectPath(ctx, m.bx, m.by, m.side, m.side, m.side * 0.045);
    ctx.clip();
    drawTiles(now);
    drawClearing(now);
    ctx.restore();

    if (selection) drawSelection(now, selection, true);
    else if (hover) drawSelection(now, hover, false);
    else if (teach) drawSelection(now, teach, false);
    if (focusCell && !selection && state === 'play') drawFocusRing(now, focusCell);
    drawParticles();
    drawRings(now);
    drawFloaters(now);

    /* white bloom on the board after a huge group */
    if (flashP >= 0 && flashP < 1 && !reduceMotion) {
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
  var shuffleCooling = false;

  function update(dt, now) {
    /* a tap made while the board was settling is applied the moment it can be */
    if (pendingTap && now >= animUntil) {
      var queued = pendingTap;
      pendingTap = null;
      applyTap(queued.r, queued.c, now);
    }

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

    /* point at the best available move if the player has gone quiet */
    if (state === 'play' && !hintDone && !hinted && !selection && !teach && now - idleSince > IDLE_HINT_MS) {
      hinted = true;
      teach = largestGroup();
    }

    /* Safety net: a board can reach a dead state without a clear to trigger
       the check (the last tiles of a run simply have no group). Cheap enough
       to run a few times a second. */
    if (state === 'play' && !pendingEndAt && now - lastEndCheck > 250) {
      lastEndCheck = now;
      if (!anyMove() || countTiles() < 3) checkEnd(now);
    }

    /* deferred game over */
    if (state === 'play' && pendingEndAt && now >= pendingEndAt) {
      endGame(now);
    }

    /* the shuffle button shows that it is briefly unavailable instead of
       swallowing clicks */
    var cooling = now < animUntil;
    if (cooling !== shuffleCooling) {
      shuffleCooling = cooling;
      shuffleBtn.classList.toggle('cooldown', cooling);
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

  var rafId = 0;

  function startLoop() {
    if (rafId) return;
    rafId = requestAnimationFrame(frame);
  }

  function stopLoop() {
    if (!rafId) return;
    cancelAnimationFrame(rafId);
    rafId = 0;
  }

  function frame(ts) {
    rafId = requestAnimationFrame(frame);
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

  /* Four sources report size changes; rebuilding the sprites on every one of
     them (dragging a window edge) is wasted work. */
  var layoutTimer = 0;

  function scheduleLayout() {
    if (layoutTimer) return;
    layoutTimer = global.setTimeout(function () {
      layoutTimer = 0;
      layoutIfNeeded();
    }, 120);
  }

  function onKeyDown(e) {
    if (e.key !== 'Escape' && e.key !== 'Esc') return;
    if (state === 'paused') {
      if (!sdkPaused) resumeGame('user');
      return;
    }
    if (state === 'play') pauseGame('user');
    /* deliberately no preventDefault: Esc belongs to the browser */
  }

  function applySave(save) {
    var b = readBest(save);
    if (b > best) best = b;
    bestAtStart = best;
    updateHud();
  }

  /* Called once the board is drawn and playable — never while the loading
     screen is still up. */
  function signalReady() {
    if (frozen) { readyPending = true; return; }
    bootEl.hidden = true;
    requestAnimationFrame(function () {
      requestAnimationFrame(function () { if (platform) platform.gameReady(); });
    });
  }

  function boot() {
    emptyGrid();
    layout();
    lastLayout = { w: Math.round(m.w), h: Math.round(m.h), dpr: m.dpr };

    if (reduceMotion) {
      FALL_MS = 0;
      POP_MS = 60;
      SHAKE_MS = 1;
    }

    randomFill();
    var now = performance.now();
    if (!reduceMotion) {
      forEachTile(function (t, r, c) {
        t.spin = now + 120 + (r + c) * 17;
      });
    }
    /* input opens as soon as the board is painted, not a second later */
    animUntil = now + (reduceMotion ? 60 : 520);
    idleSince = now;
    updateHud();

    if (global.ResizeObserver) {
      var ro = new ResizeObserver(function () { scheduleLayout(); });
      ro.observe(wrap);
    }
    global.addEventListener('resize', scheduleLayout);
    global.addEventListener('orientationchange', function () { setTimeout(scheduleLayout, 120); });
    if (global.visualViewport) {
      global.visualViewport.addEventListener('resize', scheduleLayout);
    }

    /* Pause and audio belong to the platform: no visibilitychange handler, no
       window blur handler, no in-game mute. */
    if (platform) {
      platform.onPause(function () { pauseGame('sdk'); });
      platform.onResume(function () { resumeGame('sdk'); });
      audio.setEnabled(platform.audioEnabled());
      platform.onAudioEnabledChange(function (on) { audio.setEnabled(on); });
    }

    document.addEventListener('keydown', onKeyDown);
    global.addEventListener('pointerdown', function () { audio.unlock(); }, { passive: true });

    startLoop();

    var loaded = platform ? platform.loadSave() : Promise.resolve(null);
    loaded.then(applySave, function () {});

    /* The loading screen is up, so this is the frame YouTube is told about. */
    requestAnimationFrame(function () {
      if (platform) platform.firstFrameReady();

      var capped = new Promise(function (resolve) { global.setTimeout(resolve, LOAD_WAIT_MS); });
      Promise.race([loaded, capped]).then(function () {
        var wait = Math.max(0, animUntil - performance.now()) + 60;
        global.setTimeout(signalReady, wait);
      });
    });
  }

  /* ------------------------------------------------------------------ *
   *  Small read-only surface (used for automated checks)
   * ------------------------------------------------------------------ */

  var CC = global.CC || (global.CC = {});

  /* Read-only QA surface: the guaranteed-move invariant and the teaching group
     can be asserted from outside the game. */
  CC.debug = {
    anyMove: function () { return anyMove(); },
    largest: function () { var g = largestGroup(); return g ? g.size : 0; },
    teachSize: function () { return teach ? teach.size : 0; },
    supply: function () { return supply; },
    state: function () { return state; },
    restart: function () { restart(); },
    preview: function (size) { return previewScore(size); }
  };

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
        multiplier: multiplier,
        lastSize: lastSize,
        bestMultiplier: bestMultiplier,
        biggestGroup: biggestGroup,
        tilesCleared: tilesCleared,
        shufflesLeft: shufflesLeft,
        supply: supply,
        animUntil: animUntil,
        selection: selection ? { size: selection.size, cells: selection.cells } : null,
        tiles: countTiles(),
        hasMove: anyMove(),
        hintDone: hintDone,
        hinted: hinted,
        teaching: !!teach,
        needsShuffle: needsShuffle,
        frozen: frozen,
        sdkPaused: sdkPaused,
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
    clickResume: function () { resumeGame('user'); },
    pauseGame: function () { pauseGame('user'); },
    endNow: function (now) { endGame(typeof now === 'number' ? now : performance.now()); }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})(window);
