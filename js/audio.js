/* Color Cascade — tiny procedural sound engine.
   Everything is synthesised with WebAudio: no files, no network.

   Audio state is owned by the platform: inside YouTube Playables the player's
   own mute setting drives setEnabled() through the SDK, and there is no
   in-game mute control of our own. */
(function (global) {
  'use strict';

  var ctx = null;
  var master = null;
  var enabled = true;      // mirrors the YouTube/system audio setting
  var broken = false;

  function ensure() {
    if (broken || !enabled) return null;
    if (ctx) {
      if (ctx.state === 'suspended') { ctx.resume().catch(function () {}); }
      return ctx;
    }
    try {
      var AC = global.AudioContext || global.webkitAudioContext;
      if (!AC) { broken = true; return null; }
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = 0.5;
      master.connect(ctx.destination);
    } catch (e) {
      broken = true;
      ctx = null;
      return null;
    }
    return ctx;
  }

  function now() { return ctx.currentTime; }

  function tone(opts) {
    var c = ensure();
    if (!c || !enabled) return;
    var t0 = now() + (opts.delay || 0);
    var osc = c.createOscillator();
    var gain = c.createGain();
    osc.type = opts.type || 'sine';
    osc.frequency.setValueAtTime(opts.freq, t0);
    if (opts.to) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, opts.to), t0 + opts.dur);
    }
    var peak = opts.gain == null ? 0.2 : opts.gain;
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(peak, t0 + (opts.attack || 0.008));
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + opts.dur);
    osc.connect(gain);
    gain.connect(master);
    osc.start(t0);
    osc.stop(t0 + opts.dur + 0.02);
  }

  function noise(opts) {
    var c = ensure();
    if (!c || !enabled) return;
    var dur = opts.dur || 0.3;
    var len = Math.floor(c.sampleRate * dur);
    if (len < 1) return;
    var buf = c.createBuffer(1, len, c.sampleRate);
    var data = buf.getChannelData(0);
    for (var i = 0; i < len; i++) {
      var env = 1 - i / len;
      data[i] = (Math.random() * 2 - 1) * env * env;
    }
    var src = c.createBufferSource();
    src.buffer = buf;
    var filter = c.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = opts.q || 1.1;
    var t0 = now() + (opts.delay || 0);
    filter.frequency.setValueAtTime(opts.from || 700, t0);
    filter.frequency.exponentialRampToValueAtTime(Math.max(60, opts.to || 2200), t0 + dur);
    var gain = c.createGain();
    gain.gain.value = opts.gain == null ? 0.16 : opts.gain;
    src.connect(filter);
    filter.connect(gain);
    gain.connect(master);
    src.start(t0);
    src.stop(t0 + dur + 0.02);
  }

  var SCALE = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24, 26];

  var CC = global.CC || (global.CC = {});

  CC.audio = {
    /* Called from a real user gesture. */
    unlock: function () { ensure(); },

    /* Follows the platform audio setting (YouTube mute, device volume). */
    setEnabled: function (v) {
      enabled = !!v;
      if (master) {
        try { master.gain.value = enabled ? 0.5 : 0; } catch (e) {}
      }
      if (enabled) ensure();
    },

    isEnabled: function () { return enabled; },

    /* Pause and resume the whole audio graph with the game loop. */
    suspend: function () {
      if (!ctx) return;
      try { if (ctx.state === 'running') ctx.suspend().catch(function () {}); } catch (e) {}
    },

    resume: function () {
      if (!ctx || !enabled) return;
      try { if (ctx.state === 'suspended') ctx.resume().catch(function () {}); } catch (e) {}
    },

    clear: function (size, combo) {
      var c = ensure();
      if (!c || !enabled) return;
      var step = SCALE[Math.min(SCALE.length - 1, (combo - 1) * 2 + Math.max(0, size - 3))];
      var base = 261.63 * Math.pow(2, step / 12);
      tone({ freq: base, to: base * 1.5, dur: 0.18, type: 'triangle', gain: 0.16 });
      tone({ freq: base * 2, to: base * 3, dur: 0.12, type: 'sine', gain: 0.07, delay: 0.02 });
      noise({ dur: 0.16, from: 1800, to: 5200, gain: 0.05, q: 1.6 });
    },

    invalid: function () {
      tone({ freq: 132, to: 96, dur: 0.12, type: 'sine', gain: 0.1 });
    },

    shuffle: function () {
      noise({ dur: 0.42, from: 400, to: 4200, gain: 0.1, q: 0.9 });
      tone({ freq: 320, to: 760, dur: 0.34, type: 'triangle', gain: 0.05 });
    },

    over: function (newBest) {
      var seq = newBest ? [523.25, 659.25, 783.99, 1046.5] : [523.25, 415.3, 349.23, 261.63];
      for (var i = 0; i < seq.length; i++) {
        tone({
          freq: seq[i],
          dur: newBest ? 0.42 : 0.5,
          type: newBest ? 'triangle' : 'sine',
          gain: newBest ? 0.15 : 0.13,
          delay: i * (newBest ? 0.1 : 0.13)
        });
      }
    },

    click: function () {
      tone({ freq: 660, to: 880, dur: 0.07, type: 'sine', gain: 0.07 });
    }
  };
})(window);
