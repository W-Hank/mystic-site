/* 背景音：浏览器实时合成，不加载任何音频文件。
   铺底是四和弦循环（8 秒一个），三角波 pad 经低通、延时和混响，音量压得很低；
   上面偶尔落一个五声音阶的拨弦，随机间隔 2.4–5 秒。
   开关存 localStorage 的 mystic-bgm（'on' | 'off'），默认开。
   浏览器不允许无手势发声：首次 pointerdown / keydown / touchstart 才真正启动。
   对外暴露 window.MysticBGM = { on, off, toggle, isOn, state }。 */
(function () {
  'use strict';

  var KEY = 'mystic-bgm';
  var VOL = 0.14;              /* 背景音总线目标音量（压得很低，不抢内容） */
  var CHORD_LEN = 8;           /* 每个和弦 8 秒 */

  /* 四和弦循环：Dm(add9) → Bb(add9) → F(add9) → C(add9)，全部落在中央 C 附近的低八度 */
  var CHORDS = [
    [146.83, 220.00, 329.63, 349.23],
    [116.54, 174.61, 261.63, 293.66],
    [ 87.31, 130.81, 196.00, 220.00],
    [130.81, 196.00, 293.66, 329.63]
  ];
  /* 拨弦用 D 小调五声音阶 */
  var SCALE = [293.66, 349.23, 392.00, 440.00, 523.25, 587.33, 698.46];

  var wanted = true;           /* 用户想要的状态（按钮显示的状态） */
  var unlocked = false;        /* 是否已经收到过用户手势 */
  var playing = false;
  var ctx = null, master = null, input = null;
  var nextChord = 0, chordIdx = 0;
  var chordTimer = 0, pluckTimer = 0, fadeTimer = 0;
  var active = [];             /* 存活的振荡器，关掉时统一收尾 */

  try { wanted = localStorage.getItem(KEY) !== 'off'; } catch (e) {}

  function save() {
    try { localStorage.setItem(KEY, wanted ? 'on' : 'off'); } catch (e) {}
  }

  function buildIR() {
    var len = Math.floor(ctx.sampleRate * 2.6);
    var buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (var ch = 0; ch < 2; ch++) {
      var d = buf.getChannelData(ch);
      for (var i = 0; i < len; i++) {
        var k = 1 - i / len;
        d[i] = (Math.random() * 2 - 1) * Math.pow(k, 2.6);
      }
    }
    return buf;
  }

  function initCtx() {
    if (ctx) return;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ctx = new AC();

    master = ctx.createGain();
    master.gain.value = 0;
    master.connect(ctx.destination);

    /* 所有声部先汇到 input，再分三路：干声 / 混响 / 延时 */
    input = ctx.createGain();
    input.connect(master);

    var rev = ctx.createConvolver();
    rev.buffer = buildIR();
    var revGain = ctx.createGain();
    revGain.gain.value = 0.32;
    input.connect(rev);
    rev.connect(revGain);
    revGain.connect(master);

    var delay = ctx.createDelay(1.0);
    delay.delayTime.value = 0.46;
    var damp = ctx.createBiquadFilter();
    damp.type = 'lowpass';
    damp.frequency.value = 1600;
    var fb = ctx.createGain();
    fb.gain.value = 0.36;
    var wet = ctx.createGain();
    wet.gain.value = 0.3;
    input.connect(delay);
    delay.connect(damp);
    damp.connect(fb);
    fb.connect(delay);
    delay.connect(wet);
    wet.connect(master);
  }

  function track(o) {
    active.push(o);
    o.onended = function () {
      var i = active.indexOf(o);
      if (i >= 0) active.splice(i, 1);
    };
  }

  function padChord(freqs, t0, dur) {
    var env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(1, t0 + dur * 0.32);
    env.gain.setValueAtTime(1, t0 + dur * 0.8);
    env.gain.linearRampToValueAtTime(0.0001, t0 + dur * 1.03);

    var lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 0.5;
    lp.frequency.setValueAtTime(700, t0);
    lp.frequency.linearRampToValueAtTime(980, t0 + dur * 0.5);
    lp.frequency.linearRampToValueAtTime(700, t0 + dur);
    env.connect(lp);
    lp.connect(input);

    freqs.forEach(function (f, i) {
      /* 三角波主体 */
      var o = ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.value = f;
      o.detune.value = (i % 2 ? 4 : -3);
      var g = ctx.createGain();
      g.gain.value = i === 0 ? 0.28 : 0.23;
      o.connect(g);
      g.connect(env);
      o.start(t0);
      o.stop(t0 + dur * 1.06 + 0.1);
      track(o);

      /* 高八度正弦，给一点空气感 */
      var o2 = ctx.createOscillator();
      o2.type = 'sine';
      o2.frequency.value = f * 2;
      var g2 = ctx.createGain();
      g2.gain.value = 0.055;
      o2.connect(g2);
      g2.connect(env);
      o2.start(t0);
      o2.stop(t0 + dur * 1.06 + 0.1);
      track(o2);
    });
  }

  function pluck(freq, t0) {
    var o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.value = freq;
    var g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(0.26, t0 + 0.018);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 2.6);

    var o2 = ctx.createOscillator();
    o2.type = 'triangle';
    o2.frequency.value = freq * 2;
    var g2 = ctx.createGain();
    g2.gain.value = 0.16;
    o2.connect(g2);
    g2.connect(g);

    var tail = g;
    if (ctx.createStereoPanner) {
      var pan = ctx.createStereoPanner();
      pan.pan.value = Math.random() * 1.4 - 0.7;
      g.connect(pan);
      tail = pan;
    }
    tail.connect(input);

    o.connect(g);
    o.start(t0);
    o.stop(t0 + 2.7);
    o2.start(t0);
    o2.stop(t0 + 2.7);
    track(o);
    track(o2);
  }

  function scheduleChord(when) {
    padChord(CHORDS[chordIdx % CHORDS.length], when, CHORD_LEN);
    chordIdx++;
    nextChord = when + CHORD_LEN;
  }

  function tick() {
    if (!playing || !ctx) return;
    var now = ctx.currentTime;
    if (nextChord < now + 3.5) scheduleChord(Math.max(nextChord, now + 0.05));
  }

  function schedulePluck() {
    pluckTimer = setTimeout(function () {
      if (!playing || !ctx) return;
      var n = Math.floor(Math.pow(Math.random(), 1.35) * SCALE.length);
      pluck(SCALE[Math.min(n, SCALE.length - 1)], ctx.currentTime + 0.06);
      schedulePluck();
    }, 2400 + Math.random() * 2600);
  }

  function start() {
    if (playing) return;
    initCtx();
    if (!ctx) return;
    if (ctx.state === 'suspended' && ctx.resume) { try { ctx.resume(); } catch (e) {} }
    playing = true;
    clearTimeout(fadeTimer);
    stopVoices();

    var now = ctx.currentTime;
    master.gain.cancelScheduledValues(now);
    master.gain.setValueAtTime(Math.max(master.gain.value, 0.0001), now);
    master.gain.linearRampToValueAtTime(VOL, now + 2.0);

    chordIdx = 0;
    nextChord = now + 0.15;
    scheduleChord(nextChord);
    clearInterval(chordTimer);
    chordTimer = setInterval(tick, 2000);
    clearTimeout(pluckTimer);
    pluckTimer = setTimeout(function () {
      if (!playing || !ctx) return;
      var n = Math.floor(Math.pow(Math.random(), 1.35) * SCALE.length);
      pluck(SCALE[Math.min(n, SCALE.length - 1)], ctx.currentTime + 0.06);
      schedulePluck();
    }, 1400 + Math.random() * 900);
  }

  function stopVoices() {
    var now = ctx ? ctx.currentTime : 0;
    active.slice().forEach(function (o) {
      try { o.stop(now + 0.02); } catch (e) {}
    });
    active = [];
  }

  function pause() {
    if (!playing) return;
    playing = false;
    clearInterval(chordTimer);
    clearTimeout(pluckTimer);
    if (!ctx) return;
    var now = ctx.currentTime;
    master.gain.cancelScheduledValues(now);
    master.gain.setValueAtTime(master.gain.value, now);
    master.gain.linearRampToValueAtTime(0.0001, now + 0.8);
    clearTimeout(fadeTimer);
    fadeTimer = setTimeout(function () {
      if (!playing) stopVoices();
    }, 950);
  }

  function paint() {
    var b = document.getElementById('bgmToggle');
    if (!b) return;
    b.classList.toggle('on', wanted);
    b.classList.toggle('off', !wanted);
    b.setAttribute('aria-pressed', wanted ? 'true' : 'false');
    var label = wanted ? '背景音：开（点击关闭）' : '背景音：关（点击开启）';
    b.setAttribute('aria-label', label);
    b.title = label;
  }

  function setOn(v) {
    wanted = !!v;
    save();
    paint();
    if (wanted) {
      if (unlocked) start();
    } else {
      pause();
    }
  }

  function toggle() { setOn(!wanted); }

  function unlock() {
    if (unlocked) return;
    unlocked = true;
    ['pointerdown', 'keydown', 'touchstart'].forEach(function (ev) {
      document.removeEventListener(ev, unlock, true);
    });
    if (wanted) start();
  }

  function ensureButton() {
    var b = document.getElementById('bgmToggle');
    if (!b) {
      b = document.createElement('button');
      b.id = 'bgmToggle';
      b.type = 'button';
      b.className = 'bgmtoggle bgmfloat';
      b.textContent = '\u266A';
      document.body.appendChild(b);
    }
    b.addEventListener('click', function () { toggle(); });
    paint();
  }

  function init() {
    ensureButton();
    ['pointerdown', 'keydown', 'touchstart'].forEach(function (ev) {
      document.addEventListener(ev, unlock, true);
    });
    /* 切到后台时静音收尾，回来再续上，避免定时器被节流后断和弦 */
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) {
        if (playing) pause();
      } else if (wanted && unlocked) {
        start();
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  window.MysticBGM = {
    on: function () { setOn(true); },
    off: function () { setOn(false); },
    toggle: toggle,
    isOn: function () { return wanted; },
    state: function () {
      return {
        on: wanted,
        playing: playing,
        unlocked: unlocked,
        ctx: ctx ? ctx.state : 'none',
        gain: master ? Math.round(master.gain.value * 10000) / 10000 : 0,
        vol: VOL
      };
    }
  };
})();
