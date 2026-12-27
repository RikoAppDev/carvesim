import { SEG_STRIDE, type Environment, type SkierState } from '../core/types';

export type Sound = 'gate' | 'start' | 'beep' | 'finish' | 'crash' | 'click' | 'miss' | 'step' | 'bump' | 'branches' | 'marker' | 'net' | 'shout';

/** Ridge spacing of groomed corduroy, metres. An edge crossing it hums at speed / spacing. */
const CORDUROY = 0.065;

interface Band {
  filter: BiquadFilterNode;
  gain: GainNode;
}

/** Everything is synthesised from noise and oscillators driven by the physics state; no samples. */
export class AudioEngine {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private volume = 0.8;
  private wind!: Band;
  private gust!: Band;
  private glide!: Band;
  private powder!: Band;
  private scrape!: Band;
  private hum!: { osc: OscillatorNode; gain: GainNode; filter: BiquadFilterNode };
  private chatter!: { osc: OscillatorNode; depth: GainNode };
  private pan!: StereoPannerNode;
  private lift!: { osc: OscillatorNode; gain: GainNode };
  private noise!: AudioBuffer;
  private acc = 0;
  private wasAir = false;
  private airV = 0;
  private lastPlant: [number, number] = [0, 0];
  private t = 0;

  async resume(): Promise<void> {
    if (!this.ctx) this.build();
    if (this.ctx!.state !== 'running') await this.ctx!.resume();
  }

  suspend(): void {
    void this.ctx?.suspend();
  }

  setVolume(v: number): void {
    this.volume = v;
    if (this.ctx) this.master.gain.setTargetAtTime(v * v, this.ctx.currentTime, 0.05);
  }

  private build(): void {
    const c = new AudioContext({ latencyHint: 'interactive' });
    this.ctx = c;
    const limiter = c.createDynamicsCompressor();
    limiter.threshold.value = -10;
    limiter.ratio.value = 8;
    limiter.attack.value = 0.004;
    limiter.release.value = 0.16;
    this.master = c.createGain();
    this.master.gain.value = this.volume * this.volume;
    this.master.connect(limiter).connect(c.destination);

    const n = c.sampleRate * 4;
    this.noise = c.createBuffer(2, n, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = this.noise.getChannelData(ch);
      for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    }

    const snow = c.createGain();
    this.pan = c.createStereoPanner();
    snow.connect(this.pan).connect(this.master);
    const trem = c.createGain();
    trem.connect(snow);

    this.wind = this.band('bandpass', 300, 0.55, this.master, 0.83);
    this.gust = this.band('bandpass', 900, 1.6, this.master, 1.13);
    this.glide = this.band('bandpass', 3200, 0.5, snow, 1);
    this.powder = this.band('lowpass', 620, 0.7, snow, 0.71);
    this.scrape = this.band('bandpass', 1900, 0.8, trem, 0.94);

    const hf = c.createBiquadFilter();
    hf.type = 'lowpass';
    hf.frequency.value = 900;
    const hg = c.createGain();
    hg.gain.value = 0;
    const ho = c.createOscillator();
    ho.type = 'sawtooth';
    ho.connect(hf).connect(hg).connect(snow);
    ho.start();
    this.hum = { osc: ho, gain: hg, filter: hf };

    // Edge chatter on hard snow: the ski sticks and slips some 15-25 times a second.
    const co = c.createOscillator();
    co.type = 'triangle';
    const cg = c.createGain();
    cg.gain.value = 0;
    co.connect(cg).connect(trem.gain);
    co.start();
    this.chatter = { osc: co, depth: cg };

    const lo = c.createOscillator();
    lo.type = 'triangle';
    lo.frequency.value = 58;
    const lg = c.createGain();
    lg.gain.value = 0;
    lo.connect(lg).connect(this.master);
    lo.start();
    this.lift = { osc: lo, gain: lg };
  }

  private band(type: BiquadFilterType, freq: number, q: number, to: AudioNode, rate: number): Band {
    const c = this.ctx!;
    const src = c.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    src.playbackRate.value = rate;
    const filter = c.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    const gain = c.createGain();
    gain.gain.value = 0;
    src.connect(filter).connect(gain).connect(to);
    src.start(0, Math.random() * 3);
    return { filter, gain };
  }

  update(state: SkierState, env: Environment, dt: number, near?: { lift: number; wind: number; rollers: number }): void {
    const c = this.ctx;
    if (!c || c.state !== 'running') return;
    this.acc += dt;
    this.t += dt;
    this.transients(state);
    // The grip runs over the sheaves of a tower: a row of soft knocks.
    if (near && near.rollers > 0.05) {
      this.sheaves += dt * 8.5 * near.rollers;
      if (this.sheaves >= 1) {
        this.sheaves %= 1;
        this.thump(92, 0.16 * near.rollers, 0.07);
        this.burst(900, 0.05 * near.rollers, 0.03);
      }
    }
    // 40 parameter updates per second are enough; the ramps below smooth in between.
    if (this.acc < 0.025) return;
    this.acc = 0;
    const now = c.currentTime;
    const set = (p: AudioParam, v: number, tau = 0.03) => p.setTargetAtTime(v, now, tau);

    const wx = state.vel.x - env.wind.x;
    const wy = state.vel.y - env.wind.y;
    const wz = state.vel.z - env.wind.z;
    const air = Math.sqrt(wx * wx + wy * wy + wz * wz);
    const gusts = 0.75 + 0.25 * Math.sin(this.t * 1.7) * Math.sin(this.t * 0.61 + 1);
    // Aerodynamic noise of a body grows steeply with speed; an exponent near 2.5 sounds right through a helmet.
    const w = Math.max(near?.wind ?? 0, Math.pow(Math.min(air, 45) / 45, 2.2));
    set(this.wind.gain.gain, (0.012 + 0.75 * w) * gusts, 0.08);
    set(this.wind.filter.frequency, 170 + air * 15, 0.08);
    set(this.gust.gain.gain, 0.16 * w * (1.6 - gusts), 0.12);
    set(this.gust.filter.frequency, 500 + air * 38 + 140 * Math.sin(this.t * 2.3), 0.12);

    let load = 0;
    let slip = 0;
    let groomed = 0;
    let depth = 0;
    let edge = 0;
    for (const ski of state.skis) {
      if (!ski.contact) continue;
      const s = ski.segments;
      for (let i = 0; i < s.length; i += SEG_STRIDE) {
        const l = s[i + 4];
        load += l;
        slip += Math.abs(s[i + 5]) * l;
        groomed += s[i + 6] * l;
        depth += s[i + 3] * l;
      }
      edge += Math.abs(Math.sin(ski.edge)) * ski.load;
    }
    const on = state.mode === 'ski' || state.mode === 'crash' ? 1 : 0;
    if (load > 1) {
      slip /= load;
      groomed /= load;
      depth /= load;
      edge /= load;
    }
    const press = on * Math.min(2.2, load / 900);
    const v = state.speed;
    const vn = Math.min(1, v / 28);
    const hard = env.snow.pisteHardness * groomed;

    set(this.glide.gain.gain, press * groomed * (0.03 + 0.15 * vn) * (0.7 + 0.5 * hard));
    set(this.glide.filter.frequency, 1500 + 3800 * vn);
    set(this.powder.gain.gain, press * (1 - groomed) * (0.05 + 0.5 * vn) * Math.min(1, 0.4 + depth * 4));
    set(this.powder.filter.frequency, 260 + 900 * vn);

    const skid = Math.min(1, slip / 5);
    set(this.scrape.gain.gain, press * (0.12 * edge * vn + 0.62 * Math.sqrt(skid) * Math.min(1, v / 6)) * (0.35 + 0.65 * groomed));
    set(this.scrape.filter.frequency, 800 + 1500 * hard + 1700 * skid + 900 * vn);
    set(this.scrape.filter.Q, 0.7 + 1.4 * hard);
    set(this.chatter.osc.frequency, 13 + 11 * Math.min(1, v / 20));
    set(this.chatter.depth.gain, 0.75 * hard * skid);

    // Carving across the ridges hums; skidding or running along them does not.
    const across = groomed * edge * (1 - skid) * Math.min(1, Math.abs(state.lean) * 1.8);
    set(this.hum.osc.frequency, Math.max(20, v / CORDUROY));
    set(this.hum.filter.frequency, 300 + v * 30);
    set(this.hum.gain.gain, press * across * 0.05 * vn);
    set(this.pan.pan, Math.max(-0.45, Math.min(0.45, -state.lean * 0.45)));
    set(this.lift.gain.gain, 0.09 * (near?.lift ?? 0), 0.3);
  }

  private sheaves = 0;

  private transients(s: SkierState): void {
    const air = s.mode === 'air';
    if (air) this.airV = Math.max(this.airV, -s.vel.y);
    if (this.wasAir && !air && s.mode === 'ski') {
      const hit = Math.min(1, this.airV / 9);
      if (hit > 0.12) {
        this.thump(70 + 30 * hit, 0.5 * hit, 0.18);
        this.burst(700, 0.4 * hit, 0.14);
      }
      this.airV = 0;
    }
    this.wasAir = air;
    for (let i = 0; i < 2; i++) {
      if (s.polePlant[i] > 0.5 && this.lastPlant[i] <= 0.5) this.burst(3400, 0.1, 0.035);
      this.lastPlant[i] = s.polePlant[i];
    }
  }

  private thump(freq: number, gain: number, len: number): void {
    const c = this.ctx!;
    const o = c.createOscillator();
    const g = c.createGain();
    o.frequency.setValueAtTime(freq * 1.6, c.currentTime);
    o.frequency.exponentialRampToValueAtTime(freq * 0.6, c.currentTime + len);
    g.gain.setValueAtTime(gain, c.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + len);
    o.connect(g).connect(this.master);
    o.start();
    o.stop(c.currentTime + len);
  }

  private burst(freq: number, gain: number, len: number, q = 0.9): void {
    const c = this.ctx!;
    const s = c.createBufferSource();
    s.buffer = this.noise;
    const f = c.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = freq;
    f.Q.value = q;
    const g = c.createGain();
    g.gain.setValueAtTime(gain, c.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, c.currentTime + len);
    s.connect(f).connect(g).connect(this.master);
    s.start(0, Math.random() * 3, len);
  }

  private tone(freq: number, gain: number, len: number, delay = 0): void {
    const c = this.ctx!;
    const t = c.currentTime + delay;
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = 'square';
    o.frequency.value = freq;
    const f = c.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = freq * 3;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.004);
    g.gain.setValueAtTime(gain, t + len - 0.02);
    g.gain.linearRampToValueAtTime(0, t + len);
    o.connect(f).connect(g).connect(this.master);
    o.start(t);
    o.stop(t + len);
  }

  /** A short call: two formants of an open vowel over a falling voice. */
  private voice(freq: number, gain: number, len: number, delay = 0): void {
    const c = this.ctx!;
    const t = c.currentTime + delay;
    const o = c.createOscillator();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(freq * 0.92, t);
    o.frequency.linearRampToValueAtTime(freq * 1.12, t + len * 0.25);
    o.frequency.linearRampToValueAtTime(freq * 0.8, t + len);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.03);
    g.gain.setValueAtTime(gain, t + len * 0.6);
    g.gain.exponentialRampToValueAtTime(0.001, t + len);
    for (const [f, q, k] of [[620, 6, 1], [1700, 9, 0.5], [2700, 9, 0.2]]) {
      const b = c.createBiquadFilter();
      b.type = 'bandpass';
      b.frequency.setValueAtTime(f, t);
      b.frequency.linearRampToValueAtTime(f * (f < 1000 ? 0.75 : 1.15), t + len);
      b.Q.value = q;
      const m = c.createGain();
      m.gain.value = k;
      o.connect(b).connect(m).connect(g);
    }
    g.connect(this.master);
    o.start(t);
    o.stop(t + len + 0.02);
  }

  /** `force` 0..1 scales the sounds of contacts. */
  play(name: Sound, force = 1): void {
    if (!this.ctx || this.ctx.state !== 'running') return;
    switch (name) {
      case 'beep':
        return this.tone(880, 0.12, 0.14);
      case 'start':
        return this.tone(1320, 0.14, 0.5);
      case 'gate':
        // Hinged pole: a plastic slap and the panel flapping back.
        this.burst(1500, 0.5, 0.06, 1.4);
        return this.burst(420, 0.3, 0.12, 1.2);
      case 'miss':
        this.tone(220, 0.12, 0.16);
        return this.tone(185, 0.12, 0.22, 0.17);
      case 'finish':
        this.tone(660, 0.1, 0.13);
        this.tone(880, 0.1, 0.13, 0.14);
        return this.tone(1320, 0.12, 0.4, 0.28);
      case 'crash':
        this.thump(60, 0.8, 0.3);
        return this.burst(500, 0.7, 0.5, 0.5);
      case 'step':
        // Boot on packed snow: a short crunch.
        this.burst(1900, 0.05, 0.05, 0.8);
        return this.burst(620, 0.09, 0.09, 0.7);
      case 'click':
        return this.burst(2600, 0.12, 0.02, 2);
      case 'bump':
        this.thump(75 + 40 * force, 0.75 * force, 0.16);
        return this.burst(380, 0.45 * force, 0.12, 0.8);
      case 'branches':
        /* Needles brush over the jacket, a twig snaps now and then. */
        this.burst(4200 + 1500 * Math.random(), 0.3 * force, 0.16, 0.5);
        if (Math.random() < 0.3 * force) this.burst(2100, 0.4 * force, 0.02, 3);
        return;
      case 'marker':
        this.burst(1150, 0.5 * force, 0.05, 2.2);
        return this.burst(300, 0.3 * force, 0.1, 1.4);
      case 'net':
        /* Mesh runs through the hands and over the jacket, the cable and the poles rattle. */
        this.burst(1400, 0.5 * force, 0.4, 0.5);
        this.burst(3000, 0.25 * force, 0.25, 0.8);
        return this.thump(55, 0.4 * force, 0.3);
      case 'shout':
        return this.voice(190 + 90 * Math.random(), 0.32 * force, 0.32);
    }
  }
}
