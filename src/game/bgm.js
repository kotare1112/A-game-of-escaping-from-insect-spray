import { CONFIG } from './config.js';

const G = CONFIG.bgm;
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

// 曲データ。1 小節 16 ステップ（16 分音符）× 4 小節をループ
// chords: 小節ごとの [ベースの音, 和音の構成音...]（MIDI ノート番号）
// arp: 1 小節内のアルペジオ（和音の何番目か。3 以上は 1 オクターブ上、null は休み）
// kick / snare / hat: 1 小節内で鳴らすステップ
const TRACKS = {
  // 通常時：A マイナーの追われる感じ（Am - F - G - E）
  normal: {
    bpm: G.normalBpm,
    chords: [
      [45, 57, 60, 64],
      [41, 53, 57, 60],
      [43, 55, 59, 62],
      [40, 52, 56, 59],
    ],
    arp: [0, null, 1, 2, 0, null, 1, 2, 0, null, 1, 2, 3, null, 2, 1],
    arpWave: 'square',
    arpVol: 0.22,
    arpCutoff: 1800,
    bass: [0, null, 0, null, 12, null, 0, null, 0, null, 0, null, 12, null, 0, 12], // ルートからの半音数
    bassVol: 0.5,
    kick: [0, 8, 10],
    snare: [4, 12],
    hat: [2, 6, 10, 14],
  },
  // スピードアップ時：テンポを上げて明るく疾走する（C - G - Am - F）
  boost: {
    bpm: G.boostBpm,
    chords: [
      [48, 60, 64, 67],
      [43, 55, 59, 62],
      [45, 57, 60, 64],
      [41, 53, 57, 60],
    ],
    arp: [0, 1, 2, 3, 4, 3, 2, 1, 0, 1, 2, 3, 4, 5, 4, 3],
    arpWave: 'sawtooth',
    arpVol: 0.2,
    arpCutoff: 3200,
    bass: [0, 12, 0, 12, 0, 12, 0, 12, 0, 12, 0, 12, 0, 12, 0, 12],
    bassVol: 0.45,
    kick: [0, 4, 8, 12],
    snare: [4, 12],
    hat: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
  },
};

// 通常時とスピードアップ時で別の曲を流す BGM（Web Audio で合成。音声ファイルは使わない）
export class Bgm {
  constructor(ctx, dest) {
    this.ctx = ctx;
    this.out = ctx.createGain();
    this.out.gain.value = G.volume;
    this.out.connect(dest);
    this.gains = {};
    for (const name of Object.keys(TRACKS)) {
      const g = ctx.createGain();
      g.gain.value = 0;
      g.connect(this.out);
      this.gains[name] = g;
    }
    const len = ctx.sampleRate;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    this.mode = null;
    this.step = 0;
    this.nextTime = 0;
  }

  // mode: 'normal' | 'boost' | null（止める）。毎フレーム呼ぶ。切り替え時は新しい曲を頭から鳴らす
  update(mode, muted) {
    const now = this.ctx.currentTime;
    if (mode !== this.mode) {
      for (const [name, g] of Object.entries(this.gains)) {
        g.gain.cancelScheduledValues(now);
        g.gain.setTargetAtTime(name === mode ? 1 : 0, now, name === mode ? 0.02 : G.fadeTime);
      }
      this.mode = mode;
      this.step = 0;
      this.nextTime = now + 0.05;
    }
    if (!mode) return;
    // タブが裏に回るなどで遅れたら今から鳴らし直す。ミュート中は音を作らない
    if (this.nextTime < now || muted) this.nextTime = Math.max(this.nextTime, now);
    const t = TRACKS[mode];
    const stepTime = 60 / t.bpm / 4;
    while (this.nextTime < now + G.lookAhead) {
      if (!muted) this._playStep(t, this.gains[mode], this.step, this.nextTime, stepTime);
      this.nextTime += stepTime;
      this.step = (this.step + 1) % 64;
    }
  }

  _playStep(t, dest, step, time, stepTime) {
    const s = step % 16;
    const chord = t.chords[Math.floor(step / 16)];
    const a = t.arp[s];
    if (a !== null) {
      const tones = chord.slice(1);
      const note = tones[a % tones.length] + 12 * Math.floor(a / tones.length);
      this._tone(time, mtof(note), stepTime * 0.9, t.arpWave, t.arpVol, t.arpCutoff, dest);
    }
    const b = t.bass[s];
    // ベースは倍音の多い sawtooth にする（スマホのスピーカーは低音がほぼ出ないので、倍音で聞こえるように）
    if (b !== null) this._tone(time, mtof(chord[0] + b), stepTime * 0.95, 'sawtooth', t.bassVol, 700, dest);
    if (t.kick.includes(s)) this._kick(time, dest);
    if (t.snare.includes(s)) this._noise(time, 0.12, 'bandpass', 1800, 0.35, dest);
    if (t.hat.includes(s)) this._noise(time, 0.03, 'highpass', 7000, 0.15, dest);
  }

  _tone(time, freq, dur, type, vol, cutoff, dest) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.value = freq;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = cutoff;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, time);
    g.gain.linearRampToValueAtTime(vol, time + 0.005);
    g.gain.exponentialRampToValueAtTime(0.001, time + dur);
    osc.connect(lp).connect(g).connect(dest);
    osc.start(time);
    osc.stop(time + dur + 0.02);
  }

  _kick(time, dest) {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.frequency.setValueAtTime(150, time);
    osc.frequency.exponentialRampToValueAtTime(45, time + 0.12);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.9, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + 0.18);
    osc.connect(g).connect(dest);
    osc.start(time);
    osc.stop(time + 0.2);
  }

  _noise(time, dur, type, freq, vol, dest) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, time);
    g.gain.exponentialRampToValueAtTime(0.001, time + dur);
    src.connect(f).connect(g).connect(dest);
    src.start(time, Math.random() * 0.5);
    src.stop(time + dur + 0.02);
  }
}
