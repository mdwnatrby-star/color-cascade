/* Color Cascade — YouTube Playables bridge.
 *
 * Every call into the Playables SDK is guarded. When the SDK is absent
 * (plain web hosting, offline, blocked), fails, or is running outside the
 * Playables environment, each function here is inert and the game behaves
 * exactly as it does on any ordinary web page.
 *
 * Nothing in this file throws: SDK problems are collected in
 * CC.platform.errors and reported through ytgame.health.logError().
 */
(function (global) {
  'use strict';

  var CC = global.CC || (global.CC = {});

  var LOAD_TIMEOUT_MS = 2500;      // never let a stalled loadData hold the game hostage
  var MAX_SAVE_LENGTH = 60000;     // YouTube's exit flush save is capped at 64 KiB
  var LOCAL_KEY = 'colorcascade.save.v1';
  var LEGACY_BEST_KEY = 'colorcascade.best.v1';

  var errors = [];
  var loadPromise = null;
  var loadCompleted = false;
  var firstFrameSent = false;
  var gameReadySent = false;

  function sdk() {
    try {
      return typeof global.ytgame !== 'undefined' && global.ytgame ? global.ytgame : null;
    } catch (e) {
      return null;
    }
  }

  /* True only inside the real Playables environment. Outside it the SDK is a
     documented no-op, so we keep our own storage instead of pretending. */
  function inPlayables() {
    var g = sdk();
    if (!g) return false;
    try {
      return g.IN_PLAYABLES_ENV === true;
    } catch (e) {
      return false;
    }
  }

  function note(where, err) {
    if (errors.length < 20) {
      errors.push(where + ': ' + (err && err.message ? err.message : String(err)));
    }
    var g = sdk();
    if (g && g.health && typeof g.health.logError === 'function') {
      try { g.health.logError(); } catch (e) {}
    }
  }

  /* ---------------------------------------------------------------- *
   *  Lifecycle
   * ---------------------------------------------------------------- */

  function firstFrameReady() {
    if (firstFrameSent) return;
    firstFrameSent = true;
    var g = sdk();
    if (!inPlayables() || !g.game || typeof g.game.firstFrameReady !== 'function') return;
    try { g.game.firstFrameReady(); } catch (e) { note('firstFrameReady', e); }
  }

  function gameReady() {
    if (gameReadySent) return;
    if (!firstFrameSent) firstFrameReady();      // the SDK requires this order
    gameReadySent = true;
    var g = sdk();
    if (!inPlayables() || !g.game || typeof g.game.gameReady !== 'function') return;
    try { g.game.gameReady(); } catch (e) { note('gameReady', e); }
  }

  /* ---------------------------------------------------------------- *
   *  Pause / resume — the only allowed mechanism inside Playables
   * ---------------------------------------------------------------- */

  function onPause(cb) {
    var g = sdk();
    if (!inPlayables() || !g.system || typeof g.system.onPause !== 'function') return;
    try {
      g.system.onPause(function () { try { cb(); } catch (e) { note('onPause handler', e); } });
    } catch (e) { note('onPause', e); }
  }

  function onResume(cb) {
    var g = sdk();
    if (!inPlayables() || !g.system || typeof g.system.onResume !== 'function') return;
    try {
      g.system.onResume(function () { try { cb(); } catch (e) { note('onResume handler', e); } });
    } catch (e) { note('onResume', e); }
  }

  /* ---------------------------------------------------------------- *
   *  Audio state
   * ---------------------------------------------------------------- */

  function audioEnabled() {
    var g = sdk();
    if (!inPlayables() || !g.system || typeof g.system.isAudioEnabled !== 'function') return true;
    try { return g.system.isAudioEnabled() !== false; } catch (e) { note('isAudioEnabled', e); return true; }
  }

  function onAudioEnabledChange(cb) {
    var g = sdk();
    if (!inPlayables() || !g.system || typeof g.system.onAudioEnabledChange !== 'function') return;
    try {
      g.system.onAudioEnabledChange(function (on) {
        try { cb(on !== false); } catch (e) { note('onAudioEnabledChange handler', e); }
      });
    } catch (e) { note('onAudioEnabledChange', e); }
  }

  /* ---------------------------------------------------------------- *
   *  Save data
   *
   *  Inside Playables: loadData() then saveData(), always in that order.
   *  Outside: localStorage, which is what keeps the plain web build working.
   * ---------------------------------------------------------------- */

  /* Tolerant of anything an older build (or a future one) may have written. */
  function parseSave(raw) {
    if (raw === null || raw === undefined) return null;
    if (typeof raw === 'number') return isFinite(raw) && raw >= 0 ? { best: raw } : null;
    if (typeof raw !== 'string') return null;
    var text = raw.trim();
    if (!text) return null;

    var obj = null;
    try { obj = JSON.parse(text); } catch (e) { obj = null; }

    if (obj === null) {
      var n = parseInt(text, 10);                 // a bare number from an older build
      return isFinite(n) && n >= 0 ? { best: n } : null;
    }
    if (typeof obj === 'number') return isFinite(obj) && obj >= 0 ? { best: obj } : null;
    if (typeof obj !== 'object') return null;

    var rawBest = obj.best !== undefined ? obj.best : obj.highScore;
    var best = Number(rawBest);
    if (!isFinite(best) || best < 0) best = 0;
    return { best: Math.min(1e9, Math.floor(best)) };
  }

  function localRead() {
    var save = null;
    try { save = parseSave(global.localStorage.getItem(LOCAL_KEY)); } catch (e) { save = null; }
    if (save) return save;
    /* carry over the best score this game kept before cloud saves existed */
    try {
      var legacy = parseSave(global.localStorage.getItem(LEGACY_BEST_KEY));
      if (legacy && legacy.best > 0) return legacy;
    } catch (e) {}
    return null;
  }

  function localWrite(payload) {
    try {
      global.localStorage.setItem(LOCAL_KEY, payload);
      return true;
    } catch (e) {
      return false;             // private mode / storage disabled: nothing to do
    }
  }

  function loadSave() {
    if (loadPromise) return loadPromise;

    var g = sdk();
    var useCloud = inPlayables() && g.game && typeof g.game.loadData === 'function';

    if (!useCloud) {
      loadPromise = Promise.resolve(localRead());
      return loadPromise;
    }

    loadPromise = new Promise(function (resolve) {
      var settled = false;
      var timer = global.setTimeout(function () { finish(null); }, LOAD_TIMEOUT_MS);

      function finish(value) {
        if (settled) return;
        settled = true;
        try { global.clearTimeout(timer); } catch (e) {}
        resolve(value);
      }

      try {
        var p = g.game.loadData();
        if (p && typeof p.then === 'function') {
          p.then(function (raw) {
            loadCompleted = true;
            finish(parseSave(raw));
          }, function (err) {
            note('loadData', err);
            finish(null);
          });
        } else {
          loadCompleted = true;
          finish(parseSave(p));
        }
      } catch (err) {
        note('loadData', err);
        finish(null);
      }
    });

    return loadPromise;
  }

  function writeCloud(g, payload) {
    try {
      var p = g.game.saveData(payload);
      if (p && typeof p.then === 'function') {
        return p.then(function () { return true; }, function (err) { note('saveData', err); return false; });
      }
      return Promise.resolve(true);
    } catch (err) {
      note('saveData', err);
      return Promise.resolve(false);
    }
  }

  function retryLoad(g) {
    return new Promise(function (resolve) {
      try {
        var p = g.game.loadData();
        if (p && typeof p.then === 'function') {
          p.then(function () { loadCompleted = true; resolve(true); }, function () { resolve(false); });
        } else {
          loadCompleted = true;
          resolve(true);
        }
      } catch (e) {
        resolve(false);
      }
    });
  }

  function save(data) {
    var payload;
    try { payload = JSON.stringify(data); } catch (e) { return Promise.resolve(false); }
    if (typeof payload !== 'string' || payload.length === 0 || payload.length > MAX_SAVE_LENGTH) {
      return Promise.resolve(false);
    }
    if (typeof payload.isWellFormed === 'function' && !payload.isWellFormed()) {
      return Promise.resolve(false);
    }

    var g = sdk();
    var useCloud = inPlayables() && g.game && typeof g.game.saveData === 'function';
    if (!useCloud) return Promise.resolve(localWrite(payload));

    /* saveData is rejected by YouTube until loadData has completed, so we
       always wait for it — and if it failed, try once more rather than risk
       overwriting data we never read. */
    return loadSave().then(function () {
      if (loadCompleted) return writeCloud(g, payload);
      return retryLoad(g).then(function () {
        return loadCompleted ? writeCloud(g, payload) : false;
      });
    })['catch'](function (err) {
      note('saveData', err);
      return false;
    });
  }

  /* ---------------------------------------------------------------- *
   *  Score
   * ---------------------------------------------------------------- */

  function sendScore(value) {
    var v = Math.round(Number(value));
    if (!isFinite(v) || v < 0) return Promise.resolve(false);
    var g = sdk();
    if (!inPlayables() || !g.engagement || typeof g.engagement.sendScore !== 'function') {
      return Promise.resolve(false);
    }
    try {
      var p = g.engagement.sendScore({ value: v });
      if (p && typeof p.then === 'function') {
        return p.then(function () { return true; }, function (err) { note('sendScore', err); return false; });
      }
      return Promise.resolve(true);
    } catch (err) {
      note('sendScore', err);
      return Promise.resolve(false);
    }
  }

  /* ---------------------------------------------------------------- *
   *  Ads. Both resolve false whenever there is no ad path - outside
   *  Playables, without the SDK, or when the request fails - so the
   *  game's fallback is the path a plain web player always takes.
   * ---------------------------------------------------------------- */

  function requestInterstitialAd() {
    var g = sdk();
    if (!inPlayables() || !g.ads || typeof g.ads.requestInterstitialAd !== 'function') {
      return Promise.resolve(false);
    }
    try {
      var p = g.ads.requestInterstitialAd();
      if (p && typeof p.then === 'function') {
        return p.then(function () { return true; }, function (err) { note('requestInterstitialAd', err); return false; });
      }
      return Promise.resolve(true);
    } catch (err) {
      note('requestInterstitialAd', err);
      return Promise.resolve(false);
    }
  }

  function requestRewardedAd(rewardId) {
    var g = sdk();
    if (!inPlayables() || !g.ads || typeof g.ads.requestRewardedAd !== 'function') {
      return Promise.resolve(false);
    }
    try {
      var p = g.ads.requestRewardedAd(String(rewardId));
      if (p && typeof p.then === 'function') {
        return p.then(function (earned) { return earned === true; }, function (err) { note('requestRewardedAd', err); return false; });
      }
      return Promise.resolve(false);
    } catch (err) {
      note('requestRewardedAd', err);
      return Promise.resolve(false);
    }
  }

  /* ---------------------------------------------------------------- *
   *  Read-only surface
   * ---------------------------------------------------------------- */

  CC.platform = {
    get sdkPresent() { return !!sdk(); },
    get inPlayables() { return inPlayables(); },
    get errors() { return errors.slice(); },

    firstFrameReady: firstFrameReady,
    gameReady: gameReady,
    onPause: onPause,
    onResume: onResume,
    audioEnabled: audioEnabled,
    onAudioEnabledChange: onAudioEnabledChange,
    loadSave: loadSave,
    save: save,
    sendScore: sendScore,
    requestInterstitialAd: requestInterstitialAd,
    requestRewardedAd: requestRewardedAd
  };
})(window);
